const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadService(initialValue) {
  const values = new Map();
  const sessionValues = new Map();
  const context = {
    localStorage: {
      getItem(key) {
        return values.has(key) ? values.get(key) : null;
      },
      setItem(key, value) {
        values.set(key, value);
      }
    },
    sessionStorage: {
      getItem(key) {
        return sessionValues.has(key) ? sessionValues.get(key) : null;
      },
      setItem(key, value) {
        sessionValues.set(key, value);
      }
    },
    Date,
    Math,
    JSON,
    Number,
    Error,
    Set
  };
  context.window = context;
  if (typeof initialValue !== "undefined") {
    values.set("warehousePledges", initialValue);
  }
  const storageSource = fs.readFileSync(
    path.join(__dirname, "..", "js", "storageService.js"),
    "utf8"
  );
  vm.runInNewContext(storageSource, context, { filename: "js/storageService.js" });
  const source = fs.readFileSync(
    path.join(__dirname, "..", "js", "services", "pledgeService.js"),
    "utf8"
  );
  vm.runInNewContext(source, context, { filename: "js/services/pledgeService.js" });
  context.PepsiApp.operationalDateService.setOperationalDate("2026-10-19");
  context.PepsiApp.__getPledgeStorage = () => values.get("warehousePledges");
  context.PepsiApp.__getStoredKeys = () => Array.from(values.keys());
  return context.PepsiApp;
}

test("stores each pledge independently and keeps active records after reload", () => {
  const app = loadService();
  const first = app.pledgeService.createPledge({ name: "أحمد", amount: "1000", boxCount: "12" });
  const second = app.pledgeService.createPledge({ name: "أحمد", amount: "250.50", boxCount: "3" });

  assert.notEqual(first.id, second.id);
  assert.equal(first.amountCents, 100000);
  assert.equal(first.boxCount, 12);
  assert.equal(second.amountCents, 25050);
  assert.equal(second.boxCount, 3);
  assert.ok(Number.isFinite(Date.parse(first.createdAt)));
  assert.equal(app.pledgeService.getPledges().length, 2);

  const reloaded = loadService(app.__getPledgeStorage());
  assert.equal(reloaded.pledgeService.getPledges().length, 2);
  assert.equal(reloaded.pledgeService.getPledges()[0].name, "أحمد");
  assert.equal(reloaded.pledgeService.getPledges()[0].boxCount, 3);
  assert.deepEqual(reloaded.__getStoredKeys(), ["warehousePledges"]);
});

test("keeps older pledges without a box count readable", () => {
  const oldPledge = {
    id: "pledge-old",
    name: "رهن قديم",
    amountCents: 50000,
    createdAt: "2026-10-01T10:00:00.000Z"
  };
  const app = loadService(JSON.stringify([oldPledge]));

  assert.deepEqual(app.pledgeService.getPledges(), [oldPledge]);
});

test("settles only the selected pledge and persists the remaining active records", () => {
  const app = loadService();
  const first = app.pledgeService.createPledge({ name: "شخص أول", amount: "1000", boxCount: "4" });
  const second = app.pledgeService.createPledge({ name: "شخص ثان", amount: "2000", boxCount: "8" });

  assert.equal(app.pledgeService.settlePledge(first.id), true);
  assert.deepEqual(app.pledgeService.getPledges().map((pledge) => pledge.id), [second.id]);
  assert.equal(app.pledgeService.settlePledge(first.id), false);

  const reloaded = loadService(app.__getPledgeStorage());
  assert.deepEqual(reloaded.pledgeService.getPledges().map((pledge) => pledge.id), [second.id]);
});

test("rejects missing names and invalid pledge amounts without saving", () => {
  const app = loadService();
  [
    { name: "", amount: "100", boxCount: "1" },
    { name: "شخص", amount: "", boxCount: "1" },
    { name: "شخص", amount: "0", boxCount: "1" },
    { name: "شخص", amount: "-1", boxCount: "1" },
    { name: "شخص", amount: "abc", boxCount: "1" },
    { name: "شخص", amount: "1.001", boxCount: "1" },
    { name: "شخص", amount: "100", boxCount: "" },
    { name: "شخص", amount: "100", boxCount: "0" },
    { name: "شخص", amount: "100", boxCount: "-1" },
    { name: "شخص", amount: "100", boxCount: "1.5" },
    { name: "شخص", amount: "100", boxCount: "abc" }
  ].forEach((input) => {
    assert.throws(() => app.pledgeService.createPledge(input));
  });
  assert.equal(app.pledgeService.getPledges().length, 0);
  assert.equal(app.__getPledgeStorage(), undefined);
});

test("reports corrupted pledge storage without replacing the saved value", () => {
  const app = loadService("{invalid");
  assert.throws(() => app.pledgeService.getPledges(), /تعذرت قراءة سجلات الرهن/);
  assert.equal(app.__getPledgeStorage(), "{invalid");
});
