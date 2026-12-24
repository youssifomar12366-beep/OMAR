const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadStorage(DateConstructor = Date, includeSessionStorage = true) {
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
    Date: DateConstructor,
    Math,
    JSON,
    Number,
    Error,
    Set
  };
  if (includeSessionStorage) {
    context.sessionStorage = {
      getItem(key) {
        return sessionValues.has(key) ? sessionValues.get(key) : null;
      },
      setItem(key, value) {
        sessionValues.set(key, value);
      }
    };
  }
  context.window = context;
  const source = fs.readFileSync(
    path.join(__dirname, "..", "js", "storageService.js"),
    "utf8"
  );
  vm.runInNewContext(source, context, { filename: "js/storageService.js" });
  return {
    service: context.PepsiApp.operationalDateService,
    sessionValues
  };
}

function loadOperationalServices(DateConstructor) {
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
    Date: DateConstructor,
    Math,
    JSON,
    Number,
    Error,
    Set
  };
  context.window = context;
  [
    "js/storageService.js",
    "js/services/inventoryService.js",
    "js/services/tripService.js",
    "js/services/customerService.js",
    "js/services/invoiceService.js",
    "js/services/expenseService.js",
    "js/services/purchaseService.js",
    "js/services/bonusService.js",
    "js/services/companyPaymentService.js",
    "js/services/reportService.js"
  ].forEach((relativePath) => {
    const source = fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");
    vm.runInNewContext(source, context, { filename: relativePath });
  });
  context.PepsiApp.operationalDateService.setOperationalDate("2026-10-28");
  return context.PepsiApp;
}

test("validates and keeps the selected operational date in the session", () => {
  const { service, sessionValues } = loadStorage();

  assert.equal(service.getOperationalDate(), "");
  assert.throws(() => service.setOperationalDate("2023-02-29"), /تاريخًا صحيحًا/);
  assert.throws(() => service.setOperationalDate("2024-04-31"), /تاريخًا صحيحًا/);
  assert.equal(sessionValues.size, 0);

  service.setOperationalDate("2024-02-29");
  assert.equal(service.getOperationalDate(), "2024-02-29");
  assert.equal(sessionValues.get("warehouseOperationalDate"), "2024-02-29");
  assert.equal(service.getOperationalTimestamp(), "2024-02-29");
  assert.equal(service.getOperationalDateTimeInputValue(), "2024-02-29T00:00");
  assert.equal(service.formatDate("2024-02-29"), new Date(2024, 1, 29).toLocaleDateString("ar-EG"));
  const legacyTimestamp = "2026-10-28T21:00:00.000Z";
  assert.equal(
    service.formatDate(legacyTimestamp),
    new Date(legacyTimestamp).toLocaleDateString("ar-EG")
  );
  assert.equal(service.getOperationalDateKey(legacyTimestamp), [
    new Date(legacyTimestamp).getFullYear(),
    String(new Date(legacyTimestamp).getMonth() + 1).padStart(2, "0"),
    String(new Date(legacyTimestamp).getDate()).padStart(2, "0")
  ].join("-"));
  assert.equal(service.getOperationalDayEnd().getHours(), 23);
});

test("records use the selected date even when the device clock is different", () => {
  class IncorrectDeviceDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : ["2099-12-31T23:59:59.999Z"]));
    }

    static now() {
      return Date.parse("2099-12-31T23:59:59.999Z");
    }
  }
  const { service } = loadStorage(IncorrectDeviceDate);
  service.setOperationalDate("2026-10-28");

  assert.equal(service.getOperationalTimestamp(), "2026-10-28");
  assert.equal(service.getOperationalDateTimeInputValue(), "2026-10-28T00:00");
});

test("requires an explicitly selected date when session storage is unavailable", () => {
  const { service } = loadStorage(Date, false);

  assert.equal(service.getOperationalDate(), "");
  assert.throws(() => service.getOperationalTimestamp(), /حدد التاريخ التشغيلي/);
});

test("records trips, invoices, collections, and expenses on the selected date, independent of the device clock", () => {
  class IncorrectDeviceDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : ["2099-12-31T23:59:59.999Z"]));
    }

    static now() {
      return Date.parse("2099-12-31T23:59:59.999Z");
    }
  }
  const app = loadOperationalServices(IncorrectDeviceDate);
  const product = app.inventoryService.addProduct({
    code: "P-001",
    name: "مشروب",
    unit: "كرتونة",
    purchasePrice: "100",
    salePrice: "120.50",
    openingQuantity: "10",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "متجر النور" });
  const fleet = app.tripService.getFleet();
  const trip = app.tripService.createTrip({
    vehicleId: fleet.vehicles[0].id,
    driverId: fleet.drivers[0].id,
    dateTime: "2099-12-31T23:59",
    items: [{ productId: product.id, quantity: "3" }]
  });
  app.tripService.recordReturn(trip.id, [
    { productId: product.id, quantity: "1" }
  ], "0");
  const [invoice] = app.invoiceService.createTripInvoices({
    tripId: trip.id,
    date: "2099-12-31T23:59",
    entries: [{
      customerId: customer.id,
      requestId: "operational-date-sale",
      initialPayment: "100",
      paymentMethod: "نقدي",
      items: [{ productId: product.id, quantity: "2" }]
    }]
  });
  app.tripService.completeTripSales(trip.id);
  app.invoiceService.addPayment(invoice.id, {
    amount: "50",
    method: "نقدي"
  });
  const person = app.expenseService.addPerson({ name: "أحمد" });
  app.expenseService.recordTransaction({
    requestId: "operational-date-expense",
    personId: person.id,
    type: "taken",
    amount: "20",
    description: "مصروف"
  });
  const state = app.storageService.readState();
  const daily = app.reportService.getDailySummary();
  const monthly = app.reportService.getSummary("month");

  assert.equal(trip.dateTime, "2026-10-28");
  assert.equal(trip.createdAt, "2026-10-28");
  assert.equal(app.tripService.getTrip(trip.id).returnRecord.createdAt, "2026-10-28");
  assert.equal(invoice.date, "2026-10-28");
  assert.equal(invoice.createdAt, "2026-10-28");
  assert.ok(state.payments.every((payment) => payment.createdAt === "2026-10-28"));
  assert.equal(state.expenseTransactions[0].createdAt, "2026-10-28");
  assert.equal(daily.dateKey, "2026-10-28");
  assert.equal(daily.salesCents, 24100);
  assert.equal(daily.collectionsCents, 15000);
  assert.equal(daily.expensesCents, 2000);
  assert.equal(daily.tripCount, 1);
  assert.equal(monthly.end, "2026-10-28");
  assert.equal(monthly.salesCents, 24100);
  assert.equal(monthly.expensesCents, 2000);
  assert.equal(app.operationalDateService.formatDate("2026-10-28T23:59:00.000Z").includes(":"), false);
});
