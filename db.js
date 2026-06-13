/*
 * db.js — thin IndexedDB wrapper for the learning guide.
 *
 * Classic <script> (no bundler, no modules) so the page works when opened
 * directly from the filesystem. Attaches window.LG_DB.
 *
 * Database: "ai_learning_guide" (schema version 1)
 * Object stores:
 *   meta      keyPath "key"         — bookkeeping (stores the seed version)
 *   modules   keyPath "id"          — seeded from seed.js
 *   resources keyPath "id"          — seeded from seed.js
 *   progress  keyPath "resourceId"  — user state: { resourceId, status, note, updatedAt }
 *
 * Seeding is gated by SEED_VERSION and is idempotent: on a version change the
 * `modules` and `resources` stores are cleared and repopulated, and the
 * `progress` store is NEVER touched — so done-state and notes always survive.
 */
(function () {
  "use strict";

  var DB_NAME = "ai_learning_guide";
  var DB_VERSION = 1;

  // store name -> keyPath
  var STORES = {
    meta: "key",
    modules: "id",
    resources: "id",
    progress: "resourceId",
  };

  var dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (typeof indexedDB === "undefined" || !indexedDB) {
        reject(new Error("IndexedDB is not available in this browser/context."));
        return;
      }
      var req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        Object.keys(STORES).forEach(function (name) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name, { keyPath: STORES[name] });
          }
        });
      };
      req.onsuccess = function () {
        resolve(req.result);
      };
      req.onerror = function () {
        reject(req.error || new Error("Failed to open IndexedDB."));
      };
      req.onblocked = function () {
        reject(new Error("IndexedDB open blocked by another connection."));
      };
    });
    return dbPromise;
  }

  function requestToPromise(request) {
    return new Promise(function (resolve, reject) {
      request.onsuccess = function () {
        resolve(request.result);
      };
      request.onerror = function () {
        reject(request.error);
      };
    });
  }

  function txDone(transaction) {
    return new Promise(function (resolve, reject) {
      transaction.oncomplete = function () {
        resolve();
      };
      transaction.onerror = function () {
        reject(transaction.error);
      };
      transaction.onabort = function () {
        reject(transaction.error || new Error("Transaction aborted."));
      };
    });
  }

  function getAll(store) {
    return open().then(function (db) {
      var os = db.transaction(store, "readonly").objectStore(store);
      return requestToPromise(os.getAll());
    });
  }

  function get(store, key) {
    return open().then(function (db) {
      var os = db.transaction(store, "readonly").objectStore(store);
      return requestToPromise(os.get(key));
    });
  }

  function put(store, value) {
    return open().then(function (db) {
      var t = db.transaction(store, "readwrite");
      t.objectStore(store).put(value);
      return txDone(t);
    });
  }

  // Bulk insert within a single transaction.
  function putAll(db, store, items) {
    var t = db.transaction(store, "readwrite");
    var os = t.objectStore(store);
    items.forEach(function (item) {
      os.put(item);
    });
    return txDone(t);
  }

  function clearStore(db, store) {
    var t = db.transaction(store, "readwrite");
    t.objectStore(store).clear();
    return txDone(t);
  }

  /*
   * Seed modules + resources if the stored seed version differs from the
   * seed file. Returns true if it (re)seeded, false if it was already current.
   * Never reads or writes the `progress` store.
   */
  function ensureSeeded(seed) {
    if (!seed || !Array.isArray(seed.modules) || !Array.isArray(seed.resources)) {
      return Promise.reject(new Error("Invalid seed data."));
    }
    var dbRef;
    return open()
      .then(function (db) {
        dbRef = db;
        return get("meta", "seedVersion");
      })
      .then(function (row) {
        if (row && row.value === seed.SEED_VERSION) {
          return false; // already seeded at this version — nothing to do
        }
        // Clear seed-owned stores then repopulate. progress is left untouched.
        return clearStore(dbRef, "modules")
          .then(function () {
            return clearStore(dbRef, "resources");
          })
          .then(function () {
            return putAll(dbRef, "modules", seed.modules);
          })
          .then(function () {
            return putAll(dbRef, "resources", seed.resources);
          })
          .then(function () {
            return put("meta", { key: "seedVersion", value: seed.SEED_VERSION });
          })
          .then(function () {
            return true;
          });
      });
  }

  window.LG_DB = {
    open: open,
    getAll: getAll,
    get: get,
    put: put,
    ensureSeeded: ensureSeeded,
  };
})();
