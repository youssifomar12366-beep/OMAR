const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadServices(initialStorageValue) {
  const values = new Map();
  const sessionValues = new Map();
  if (typeof initialStorageValue !== "undefined") {
    values.set("pepsi_inventory_frontend_v1", initialStorageValue);
  }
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
  [
    "js/storageService.js",
    "js/services/inventoryService.js",
    "js/services/customerService.js",
    "js/services/purchaseService.js",
    "js/services/bonusService.js",
    "js/services/companyPaymentService.js",
    "js/services/tripService.js",
    "js/services/invoiceService.js",
    "js/services/expenseService.js",
    "js/services/reportService.js"
  ].forEach((relativePath) => {
    const source = fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");
    vm.runInNewContext(source, context, { filename: relativePath });
  });
  const today = new Date();
  context.PepsiApp.operationalDateService.setOperationalDate(
    [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0")].join("-")
  );
  return context.PepsiApp;
}

test("includes persisted company bonuses in profit once without changing other account data", () => {
  const app = loadServices();
  const product = app.inventoryService.addProduct({
    code: "B-001",
    name: "صنف البونص",
    unit: "قطعة",
    purchasePrice: "5",
    salePrice: "10",
    openingQuantity: "3",
    lowStockThreshold: "0"
  });
  const beforeState = app.storageService.readState();

  app.bonusService.createBonus({ requestId: "bonus-500", amount: "500" });
  app.bonusService.createBonus({ requestId: "bonus-200", amount: "200" });
  const now = new Date();
  const today = new Date(now);

  const stateWithBonuses = app.storageService.readState();
  const report = app.reportService.getSummary("month", now);
  const daily = app.reportService.getDailySummary(today);

  assert.equal(stateWithBonuses.bonusTransactions.length, 2);
  assert.equal(report.bonusesCents, 70000);
  assert.equal(report.profitCents, 70000);
  assert.equal(daily.bonusesCents, 70000);
  assert.equal(daily.profitCents, 70000);
  assert.equal(stateWithBonuses.invoices.length, beforeState.invoices.length);
  assert.equal(stateWithBonuses.payments.length, beforeState.payments.length);
  assert.equal(stateWithBonuses.stockMovements.length, beforeState.stockMovements.length);
  assert.equal(app.inventoryService.getProducts()[0].stockQuantityMilli, 3000);

  const persistedState = JSON.stringify(stateWithBonuses);
  const reloadedApp = loadServices(persistedState);
  assert.equal(reloadedApp.bonusService.getBonuses().length, 2);
  assert.equal(reloadedApp.reportService.getSummary("month", now).profitCents, 70000);
  assert.equal(reloadedApp.reportService.getDailySummary(today).profitCents, 70000);
});

test("rejects invalid bonus amounts and makes retries with the same request id idempotent", () => {
  const app = loadServices();
  ["", "0", "-1", "not-a-number", "1.001"].forEach((amount) => {
    assert.throws(
      () => app.bonusService.createBonus({ requestId: "invalid-" + amount, amount }),
      /مبلغ البونص/
    );
  });

  const first = app.bonusService.createBonus({
    requestId: "bonus-retry",
    amount: "500"
  });
  const retry = app.bonusService.createBonus({
    requestId: "bonus-retry",
    amount: "500"
  });
  assert.equal(retry.id, first.id);
  assert.throws(() => app.bonusService.createBonus({
    requestId: "bonus-retry",
    amount: "200"
  }), /بيانات مختلفة/);
  assert.equal(app.bonusService.getBonuses().length, 1);
  assert.equal(app.reportService.getSummary("month", new Date()).profitCents, 50000);
});

function addCompanyDebt(app, code, amount, paidAmount) {
  const product = app.inventoryService.addProduct({
    code,
    name: "صنف مديونية الشركة",
    unit: "قطعة",
    purchasePrice: amount,
    salePrice: "0",
    openingQuantity: "0",
    lowStockThreshold: "0"
  });
  app.purchaseService.createPurchase({
    requestId: "purchase-" + code,
    supplierId: "supplier-company",
    items: [{
      productId: product.id,
      quantity: "1",
      purchasePrice: amount,
      salePrice: "0"
    }],
    paidAmount
  });
}

test("settles company debt before adding the remaining bonus to profit", () => {
  const app = loadServices();

  addCompanyDebt(app, "B-010", "3000", "0");
  const bonus = app.bonusService.createBonus({
    requestId: "bonus-settle-full",
    amount: "5000"
  });
  const now = new Date();
  assert.equal(bonus.amountCents, 500000);
  assert.equal(bonus.settledCents, 300000);
  assert.equal(bonus.profitCents, 200000);
  assert.equal(app.purchaseService.getSummary().balanceCents, 0);
  assert.equal(app.reportService.getSummary("month", now).profitCents, 200000);

  const reloaded = loadServices(JSON.stringify(app.storageService.readState()));
  assert.equal(reloaded.purchaseService.getSummary().balanceCents, 0);
  assert.equal(reloaded.reportService.getSummary("month", now).profitCents, 200000);
});

test("partially settles company debt and adds no profit when the bonus is fully applied", () => {
  const app = loadServices();
  addCompanyDebt(app, "B-011", "5000", "0");

  const bonus = app.bonusService.createBonus({
    requestId: "bonus-settle-partial",
    amount: "2000"
  });
  assert.equal(bonus.settledCents, 200000);
  assert.equal(bonus.profitCents, 0);
  assert.equal(app.purchaseService.getSummary().balanceCents, 300000);
  assert.equal(app.reportService.getSummary("month", new Date()).profitCents, 0);
});

test("adds the full bonus to profit when there is no company debt", () => {
  const app = loadServices();
  const bonus = app.bonusService.createBonus({
    requestId: "bonus-no-debt",
    amount: "1500"
  });

  assert.equal(bonus.settledCents, 0);
  assert.equal(bonus.profitCents, 150000);
  assert.equal(app.purchaseService.getSummary().balanceCents, 0);
  assert.equal(app.reportService.getSummary("month", new Date()).profitCents, 150000);

  const reloaded = loadServices(JSON.stringify(app.storageService.readState()));
  assert.equal(reloaded.purchaseService.getSummary().balanceCents, 0);
  assert.equal(reloaded.reportService.getSummary("month", new Date()).profitCents, 150000);
});

test("settles only recorded payable amounts and preserves existing purchases and customer balances", () => {
  const app = loadServices();
  const product = app.inventoryService.addProduct({
    code: "B-012",
    name: "صنف مسدد",
    unit: "قطعة",
    purchasePrice: "1000",
    salePrice: "0",
    openingQuantity: "0",
    lowStockThreshold: "0"
  });
  app.purchaseService.createPurchase({
    requestId: "purchase-paid-company",
    supplierId: "supplier-company",
    items: [{
      productId: product.id,
      quantity: "1",
      purchasePrice: "1000",
      salePrice: "0"
    }],
    paidAmount: "1000"
  });
  const customer = app.customerService.addCustomer({ name: "عميل دون تغيير" });
  const balanceBefore = app.customerService.getCustomer(customer.id).balanceCents;

  const bonus = app.bonusService.createBonus({
    requestId: "bonus-paid-purchase",
    amount: "1500"
  });
  assert.equal(bonus.settledCents, 0);
  assert.equal(bonus.profitCents, 150000);
  assert.equal(app.purchaseService.getSummary().balanceCents, 0);
  assert.equal(app.customerService.getCustomer(customer.id).balanceCents, balanceBefore);
});

test("summarizes monthly and yearly purchases, posted sales, expenses, payments, and purchase-cost profit", () => {
  const app = loadServices();
  const now = new Date("2026-10-22T12:00:00.000Z");
  const oldDate = "2025-11-01T10:00:00.000Z";
  const recentDate = "2026-10-10T10:00:00.000Z";
  const product = app.inventoryService.addProduct({
    code: "R-001",
    name: "صنف التقرير",
    unit: "قطعة",
    purchasePrice: "0",
    salePrice: "0",
    openingQuantity: "0",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "عميل التقرير" });
  const person = app.expenseService.addPerson({ name: "مصروف التقرير" });
  const oldPurchase = app.purchaseService.createPurchase({
    requestId: "purchase-old",
    supplierId: "supplier-company",
    items: [{ productId: product.id, quantity: "10", purchasePrice: "5", salePrice: "10" }],
    paidAmount: "30"
  });
  const oldInvoice = app.invoiceService.createInvoice({
    requestId: "invoice-old",
    customerId: customer.id,
    date: oldDate,
    items: [{ productId: product.id, quantity: "2", unitPrice: "10" }],
    initialPayment: "0"
  });
  const recentPurchase = app.purchaseService.createPurchase({
    requestId: "purchase-recent",
    supplierId: "supplier-company",
    items: [{ productId: product.id, quantity: "10", purchasePrice: "10", salePrice: "25" }],
    paidAmount: "60"
  });
  app.companyPaymentService.createPayment({
    requestId: "company-payment-report-period",
    amount: "5",
    notes: "سداد تقرير"
  });
  app.storageService.updateState((state) => {
    state.companyPayments.find((payment) => payment.requestId === "company-payment-report-period")
      .createdAt = recentDate;
    return state;
  });
  const recentInvoice = app.invoiceService.createInvoice({
    requestId: "invoice-recent",
    customerId: customer.id,
    date: recentDate,
    items: [{ productId: product.id, quantity: "4", unitPrice: "25" }],
    initialPayment: "0"
  });
  const oldExpense = app.expenseService.recordTransaction({
    requestId: "expense-old",
    personId: person.id,
    type: "taken",
    amount: "3",
    description: "قديم"
  });
  const recentExpense = app.expenseService.recordTransaction({
    requestId: "expense-recent",
    personId: person.id,
    type: "taken",
    amount: "5",
    description: "حديث"
  });

  app.storageService.updateState((state) => {
    state.purchases.find((purchase) => purchase.id === oldPurchase.id).createdAt = oldDate;
    state.stockMovements.filter((movement) => movement.sourceId === oldPurchase.id)
      .forEach((movement) => { movement.createdAt = oldDate; });
    state.invoices.find((invoice) => invoice.id === oldInvoice.id).createdAt = oldDate;
    state.invoices.find((invoice) => invoice.id === oldInvoice.id).date = oldDate;
    state.purchases.find((purchase) => purchase.id === recentPurchase.id).createdAt = recentDate;
    state.stockMovements.filter((movement) => movement.sourceId === recentPurchase.id)
      .forEach((movement) => { movement.createdAt = recentDate; });
    state.invoices.find((invoice) => invoice.id === recentInvoice.id).createdAt = recentDate;
    state.invoices.find((invoice) => invoice.id === recentInvoice.id).date = recentDate;
    state.expenseTransactions.find((transaction) => transaction.id === oldExpense.id).createdAt = oldDate;
    state.expenseTransactions.find((transaction) => transaction.id === recentExpense.id).createdAt = recentDate;
    return state;
  });

  const month = app.reportService.getSummary("month", now);
  assert.equal(month.purchasesCents, 10000);
  assert.equal(month.salesCents, 10000);
  assert.equal(month.expensesCents, 500);
  assert.equal(month.companyPaymentsCents, 6500);
  assert.equal(month.costOfGoodsSoldCents, 2000);
  assert.equal(month.profitCents, 7500);

  const year = app.reportService.getSummary("year", now);
  assert.equal(year.purchasesCents, 15000);
  assert.equal(year.salesCents, 12000);
  assert.equal(year.expensesCents, 800);
  assert.equal(year.companyPaymentsCents, 9500);
  assert.equal(year.costOfGoodsSoldCents, 3000);
  assert.equal(year.profitCents, 8200);
});

test("estimates opening-stock cost from the current purchase price and flags the estimate", () => {
  const app = loadServices();
  const now = new Date("2026-10-22T12:00:00.000Z");
  app.operationalDateService.setOperationalDate("2026-10-22");
  const product = app.inventoryService.addProduct({
    code: "R-002",
    name: "مخزون بلا تكلفة",
    unit: "قطعة",
    purchasePrice: "7",
    salePrice: "10",
    openingQuantity: "5",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "عميل مخزون" });
  app.invoiceService.createInvoice({
    customerId: customer.id,
    date: "2026-10-20T10:00:00.000Z",
    items: [{ productId: product.id, quantity: "2", unitPrice: "10" }],
    initialPayment: "0"
  });

  const summary = app.reportService.getSummary("month", now);
  assert.equal(summary.salesCents, 2000);
  assert.equal(summary.costOfGoodsSoldCents, 1400);
  assert.equal(summary.hasEstimatedCost, true);
  assert.equal(summary.hasUncostedSales, false);
  assert.equal(summary.profitCents, 600);
});

test("keeps profit unavailable only when the product has no readable purchase price", () => {
  const app = loadServices();
  const now = new Date("2026-10-22T12:00:00.000Z");
  app.operationalDateService.setOperationalDate("2026-10-22");
  const product = app.inventoryService.addProduct({
    code: "R-004",
    name: "منتج دون سعر شراء",
    unit: "قطعة",
    purchasePrice: "",
    salePrice: "10",
    openingQuantity: "5",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "عميل دون تكلفة" });
  app.invoiceService.createInvoice({
    customerId: customer.id,
    date: "2026-10-20T10:00:00.000Z",
    items: [{ productId: product.id, quantity: "2", unitPrice: "10" }],
    initialPayment: "0"
  });

  const summary = app.reportService.getSummary("month", now);
  assert.equal(summary.salesCents, 2000);
  assert.equal(summary.hasUncostedSales, true);
  assert.equal(summary.profitCents, null);
});

test("excludes cancelled invoices and never includes repayment transactions as expenses", () => {
  const app = loadServices();
  const now = new Date("2026-10-22T23:59:59.999");
  app.operationalDateService.setOperationalDate("2026-10-22");
  const product = app.inventoryService.addProduct({
    code: "R-003",
    name: "صنف الإلغاء",
    unit: "قطعة",
    purchasePrice: "0",
    salePrice: "10",
    openingQuantity: "5",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "عميل الإلغاء" });
  const person = app.expenseService.addPerson({ name: "شخص السداد" });
  const invoice = app.invoiceService.createInvoice({
    customerId: customer.id,
    date: "2026-10-20T10:00:00.000Z",
    items: [{ productId: product.id, quantity: "1", unitPrice: "10" }],
    initialPayment: "0"
  });
  app.invoiceService.cancelInvoice(invoice.id, "اختبار إلغاء");
  app.expenseService.recordTransaction({
    requestId: "expense-take",
    personId: person.id,
    type: "taken",
    amount: "10",
    description: ""
  });
  app.expenseService.recordTransaction({
    requestId: "expense-repay",
    personId: person.id,
    type: "repaid",
    amount: "4",
    description: ""
  });

  const summary = app.reportService.getSummary("month", now);
  assert.equal(summary.salesCents, 0);
  assert.equal(summary.expensesCents, 1000);
});

test("adds only actual repayments to profit in their transaction period without changing expenses", () => {
  const app = loadServices();
  const now = new Date("2026-10-22T12:00:00.000Z");
  const person = app.expenseService.addPerson({ name: "مديونية شخص" });
  const taken = app.expenseService.recordTransaction({
    requestId: "profit-taken",
    personId: person.id,
    type: "taken",
    amount: "1000",
    description: ""
  });
  const firstRepayment = app.expenseService.recordTransaction({
    requestId: "profit-repayment-1",
    personId: person.id,
    type: "repaid",
    amount: "400",
    description: ""
  });
  app.storageService.updateState((state) => {
    state.expenseTransactions.find((entry) => entry.id === taken.id).createdAt =
      "2025-11-01T10:00:00.000Z";
    state.expenseTransactions.find((entry) => entry.id === firstRepayment.id).createdAt =
      "2026-10-10T10:00:00.000Z";
    return state;
  });

  const monthly = app.reportService.getSummary("month", now);
  assert.equal(monthly.expensesCents, 0);
  assert.equal(monthly.profitCents, 40000);

  const yearly = app.reportService.getSummary("year", now);
  assert.equal(yearly.expensesCents, 100000);
  assert.equal(yearly.profitCents, -60000);

  const secondRepayment = app.expenseService.recordTransaction({
    requestId: "profit-repayment-2",
    personId: person.id,
    type: "repaid",
    amount: "600",
    description: ""
  });
  app.storageService.updateState((state) => {
    state.expenseTransactions.find((entry) => entry.id === secondRepayment.id).createdAt =
      "2026-10-20T10:00:00.000Z";
    return state;
  });

  const repaidYear = app.reportService.getSummary("year", now);
  assert.equal(repaidYear.expensesCents, 100000);
  assert.equal(repaidYear.profitCents, 0);
  assert.equal(app.expenseService.getPeople()[0].balanceCents, 0);
});

test("summarizes daily sales, trip collections, current-day debt, expenses, profit, and separate trips", () => {
  const app = loadServices();
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const todayIso = today.toISOString();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayIso = yesterday.toISOString();
  const product = app.inventoryService.addProduct({
    code: "D-001",
    name: "صنف يومي",
    unit: "قطعة",
    purchasePrice: "2",
    salePrice: "10",
    openingQuantity: "10",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "عميل يومي" });
  const person = app.expenseService.addPerson({ name: "مصروف يومي" });

  app.storageService.updateState((state) => {
    [
      ["trip-today-1", "TR-TODAY-1", todayIso, 2000],
      ["trip-today-2", "TR-TODAY-2", todayIso, 1000],
      ["trip-yesterday", "TR-YESTERDAY", yesterdayIso, 1000]
    ].forEach(([id, number, dateTime, quantityMilli]) => {
      state.trips.push({
        id,
        number,
        vehicleId: "vehicle-1",
        vehicleName: "عربية 1",
        driverId: "driver-1",
        driverName: "محمد",
        dateTime,
        createdAt: dateTime,
        status: "returned",
        items: [{
          productId: product.id,
          code: product.code,
          name: product.name,
          unit: product.unit,
          salePriceCents: product.salePriceCents,
          quantityMilli
        }],
        replenishments: [],
        returnRecord: {
          id: "return-" + id,
          createdAt: dateTime,
          cashReturnedCents: 0,
          reconciliationReview: null,
          items: [{ productId: product.id, quantityMilli: 0 }]
        }
      });
    });
    return state;
  });

  const todayInvoice = app.invoiceService.createInvoice({
    requestId: "daily-invoice-today",
    customerId: customer.id,
    tripId: "trip-today-1",
    date: todayIso,
    items: [{ productId: product.id, quantity: "2", unitPrice: "10" }],
    initialPayment: "0"
  });
  app.operationalDateService.setOperationalDate(
    [yesterday.getFullYear(), String(yesterday.getMonth() + 1).padStart(2, "0"),
      String(yesterday.getDate()).padStart(2, "0")].join("-")
  );
  const oldInvoice = app.invoiceService.createInvoice({
    requestId: "daily-invoice-old",
    customerId: customer.id,
    tripId: "trip-yesterday",
    date: yesterdayIso,
    items: [{ productId: product.id, quantity: "1", unitPrice: "10" }],
    initialPayment: "0"
  });
  app.operationalDateService.setOperationalDate(
    [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0")].join("-")
  );
  app.invoiceService.addPayment(todayInvoice.id, {
    amount: "5",
    method: "نقدي",
    notes: ""
  });
  app.invoiceService.addPayment(oldInvoice.id, {
    amount: "3",
    method: "نقدي",
    notes: ""
  });
  const taken = app.expenseService.recordTransaction({
    requestId: "daily-expense",
    personId: person.id,
    type: "taken",
    amount: "5",
    description: ""
  });
  const repaid = app.expenseService.recordTransaction({
    requestId: "daily-repayment",
    personId: person.id,
    type: "repaid",
    amount: "2",
    description: ""
  });
  app.storageService.updateState((state) => {
    [taken.id, repaid.id].forEach((id) => {
      state.expenseTransactions.find((entry) => entry.id === id).createdAt = todayIso;
    });
    state.payments.forEach((payment) => { payment.createdAt = todayIso; });
    return state;
  });

  const summary = app.reportService.getDailySummary(today);
  assert.equal(summary.salesCents, 2000);
  assert.equal(summary.collectionsCents, 800);
  assert.equal(summary.debtCents, 1500);
  assert.equal(summary.expensesCents, 500);
  assert.equal(summary.profitCents, 1300);
  assert.equal(summary.tripCount, 2);
  assert.equal(summary.hasEstimatedCost, true);
  assert.equal(summary.hasUncostedSales, false);

  const nextDay = new Date(today);
  nextDay.setDate(nextDay.getDate() + 1);
  const nextDaySummary = app.reportService.getDailySummary(nextDay);
  assert.equal(nextDaySummary.salesCents, 0);
  assert.equal(nextDaySummary.collectionsCents, 0);
  assert.equal(nextDaySummary.debtCents, 0);
  assert.equal(nextDaySummary.expensesCents, 0);
  assert.equal(nextDaySummary.profitCents, 0);
  assert.equal(nextDaySummary.tripCount, 0);
  assert.equal(app.storageService.readState().invoices.length, 2);
});

test("refreshes daily values after transaction dates or records change and excludes old trader debt", () => {
  const app = loadServices();
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const product = app.inventoryService.addProduct({
    code: "D-002",
    name: "صنف مديونية",
    unit: "قطعة",
    purchasePrice: "1",
    salePrice: "4",
    openingQuantity: "10",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "صاحب رصيد قديم" });
  app.operationalDateService.setOperationalDate(
    [yesterday.getFullYear(), String(yesterday.getMonth() + 1).padStart(2, "0"),
      String(yesterday.getDate()).padStart(2, "0")].join("-")
  );
  const oldInvoice = app.invoiceService.createInvoice({
    requestId: "old-debt-invoice",
    customerId: customer.id,
    date: yesterday.toISOString(),
    items: [{ productId: product.id, quantity: "2", unitPrice: "4" }],
    initialPayment: "0"
  });
  app.operationalDateService.setOperationalDate(
    [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0")].join("-")
  );
  const todayInvoice = app.invoiceService.createInvoice({
    requestId: "new-debt-invoice",
    customerId: customer.id,
    date: today.toISOString(),
    items: [{ productId: product.id, quantity: "1", unitPrice: "4" }],
    initialPayment: "0"
  });

  assert.equal(app.reportService.getDailySummary(today).debtCents, 400);
  app.storageService.updateState((state) => {
    state.invoices.find((invoice) => invoice.id === todayInvoice.id).date =
      yesterday.toISOString();
    return state;
  });
  assert.equal(app.reportService.getDailySummary(today).debtCents, 0);
  assert.equal(app.storageService.readState().invoices.length, 2);
  assert.ok(oldInvoice.id);
});

test("keeps a prior day's invoice debt unchanged after a later collection", () => {
  const app = loadServices();
  const product = app.inventoryService.addProduct({
    code: "H-001",
    name: "صنف بتاريخ مختلف",
    unit: "قطعة",
    purchasePrice: "1",
    salePrice: "10",
    openingQuantity: "5",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "عميل تحصيل لاحق" });
  app.operationalDateService.setOperationalDate("2026-10-19");
  app.invoiceService.createInvoice({
    requestId: "historical-debt-invoice",
    customerId: customer.id,
    items: [{ productId: product.id, quantity: "1", unitPrice: "10" }]
  });

  const previousDate = new Date(2026, 9, 19, 12);
  const collectionDate = new Date(2026, 9, 20, 12);
  assert.equal(app.reportService.getDailySummary(previousDate).debtCents, 1000);
  app.operationalDateService.setOperationalDate("2026-10-20");
  app.invoiceService.addCustomerPayment(customer.id, {
    requestId: "later-debt-payment",
    amount: "10",
    method: "نقدي"
  });

  assert.equal(app.reportService.getDailySummary(previousDate).debtCents, 1000);
  assert.equal(app.reportService.getDailySummary(collectionDate).debtCents, 0);
  assert.equal(app.customerService.getCustomer(customer.id).outstandingCents, 0);
});

test("orders FIFO inventory events globally and preserves the sequence after reload", () => {
  const app = loadServices();
  app.operationalDateService.setOperationalDate("2026-10-19");
  const product = app.inventoryService.addProduct({
    code: "F-001",
    name: "صنف ترتيب المخزون",
    unit: "قطعة",
    purchasePrice: "5",
    salePrice: "10",
    openingQuantity: "1",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "عميل FIFO" });
  const firstInvoiceInput = {
    requestId: "fifo-sale-before-purchase",
    customerId: customer.id,
    items: [{ productId: product.id, quantity: "1", unitPrice: "10" }]
  };
  const firstInvoice = app.invoiceService.createInvoice(firstInvoiceInput);
  const purchaseInput = {
    requestId: "fifo-purchase-after-sale",
    supplierId: "supplier-company",
    items: [{
      productId: product.id,
      quantity: "1",
      purchasePrice: "20",
      salePrice: "30"
    }],
    paidAmount: "0"
  };
  const purchase = app.purchaseService.createPurchase(purchaseInput);
  const secondInvoiceInput = {
    requestId: "fifo-sale-after-purchase",
    customerId: customer.id,
    items: [{ productId: product.id, quantity: "1", unitPrice: "30" }]
  };
  const secondInvoice = app.invoiceService.createInvoice(secondInvoiceInput);
  const firstSummary = app.reportService.getSummary("month", new Date(2026, 9, 19, 12));
  const savedState = app.storageService.readState();

  assert.deepEqual(savedState.inventoryEvents.map((event) => event.sequence), [1, 2, 3, 4]);
  assert.deepEqual(savedState.inventoryEvents.map((event) => event.type), [
    "opening", "invoice_sale", "purchase", "invoice_sale"
  ]);
  assert.equal(savedState.invoices.find((invoice) => invoice.id === firstInvoice.id)
    .inventorySequence, 2);
  assert.equal(purchase.inventorySequence, 3);
  assert.equal(savedState.invoices.find((invoice) => invoice.id === secondInvoice.id)
    .inventorySequence, 4);
  assert.equal(firstSummary.costOfGoodsSoldCents, 2500);
  assert.equal(firstSummary.profitCents, 1500);
  assert.equal(firstSummary.hasEstimatedCost, true);

  const eventCount = savedState.inventoryEvents.length;
  app.invoiceService.createInvoice(firstInvoiceInput);
  app.purchaseService.createPurchase(purchaseInput);
  assert.equal(app.storageService.readState().inventoryEvents.length, eventCount);
  assert.equal(
    app.storageService.readState().stockMovements
      .filter((movement) => movement.type === "invoice_sale").length,
    2
  );

  const reloaded = loadServices(JSON.stringify(app.storageService.readState()));
  reloaded.operationalDateService.setOperationalDate("2026-10-20");
  const nextPurchase = reloaded.purchaseService.createPurchase({
    requestId: "fifo-purchase-next-day",
    supplierId: "supplier-company",
    items: [{
      productId: product.id,
      quantity: "1",
      purchasePrice: "40",
      salePrice: "50"
    }],
    paidAmount: "0"
  });
  const reloadedState = reloaded.storageService.readState();
  assert.equal(nextPurchase.inventorySequence, 5);
  assert.equal(reloadedState.nextInventorySequence, 6);
  assert.equal(reloadedState.inventoryEvents[4].createdAt, "2026-10-20");
  assert.equal(reloadedState.inventoryEvents[4].sequence, 5);
  assert.equal(reloaded.reportService.getSummary("month", new Date(2026, 9, 19, 12))
    .costOfGoodsSoldCents, firstSummary.costOfGoodsSoldCents);
});

test("sequences trip issue, replenishment, return, and invoice cost without duplicate stock effects", () => {
  const app = loadServices();
  app.operationalDateService.setOperationalDate("2026-10-19");
  const product = app.inventoryService.addProduct({
    code: "F-002",
    name: "صنف طلعة مرتب",
    unit: "كرتونة",
    purchasePrice: "5",
    salePrice: "10",
    openingQuantity: "2",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "عميل طلعة مرتبة" });
  const fleet = app.tripService.getFleet();
  const trip = app.tripService.createTrip({
    vehicleId: fleet.vehicles[0].id,
    driverId: fleet.drivers[0].id,
    dateTime: "2026-10-19",
    items: [{ productId: product.id, quantity: "1" }]
  });
  const purchase = app.purchaseService.createPurchase({
    requestId: "trip-sequence-purchase",
    supplierId: "supplier-company",
    items: [{
      productId: product.id,
      quantity: "1",
      purchasePrice: "20",
      salePrice: "30"
    }],
    paidAmount: "0"
  });
  const replenishmentInput = {
    requestId: "trip-sequence-replenishment",
    productId: product.id,
    quantity: "1"
  };
  app.tripService.addReplenishment(trip.id, replenishmentInput);
  const eventCountAfterReplenishment = app.storageService.readState().inventoryEvents.length;
  app.tripService.addReplenishment(trip.id, replenishmentInput);
  assert.equal(app.storageService.readState().inventoryEvents.length, eventCountAfterReplenishment);
  assert.throws(() => app.tripService.addReplenishment(trip.id, {
    ...replenishmentInput,
    quantity: "0.5"
  }), /مستخدم لعملية أخرى/);

  app.tripService.recordReturn(trip.id, [{ productId: product.id, quantity: "1" }], "0");
  const invoice = app.invoiceService.createTripInvoices({
    tripId: trip.id,
    entries: [{
      customerId: customer.id,
      requestId: "trip-sequence-invoice",
      initialPayment: "0",
      items: [{ productId: product.id, quantity: "1" }]
    }]
  })[0];
  const state = app.storageService.readState();
  const summary = app.reportService.getSummary("month", new Date(2026, 9, 19, 12));

  assert.deepEqual(state.inventoryEvents.map((event) => event.sequence), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(state.inventoryEvents.map((event) => event.type), [
    "opening", "trip_issue", "purchase", "trip_replenishment", "trip_return", "invoice_sale"
  ]);
  assert.equal(purchase.inventorySequence, 3);
  assert.equal(state.invoices.find((item) => item.id === invoice.id).inventorySequence, 6);
  assert.equal(summary.costOfGoodsSoldCents, 500);
  assert.equal(summary.profitCents, 500);
  assert.equal(app.inventoryService.getProducts()[0].stockQuantityMilli, 2000);
  assert.equal(
    app.inventoryService.getMovements(product.id)
      .filter((movement) => movement.type === "trip_issue").length,
    1
  );
  assert.equal(
    app.inventoryService.getMovements(product.id)
      .filter((movement) => movement.type === "trip_replenishment").length,
    1
  );
});

test("restores sequenced FIFO lots when an unpaid direct invoice is cancelled", () => {
  const app = loadServices();
  app.operationalDateService.setOperationalDate("2026-10-19");
  const product = app.inventoryService.addProduct({
    code: "F-003",
    name: "صنف فاتورة ملغاة",
    unit: "قطعة",
    purchasePrice: "5",
    salePrice: "10",
    openingQuantity: "2",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "عميل إلغاء مرتبة" });
  const cancelledInvoice = app.invoiceService.createInvoice({
    requestId: "fifo-cancelled-sale",
    customerId: customer.id,
    items: [{ productId: product.id, quantity: "1", unitPrice: "10" }]
  });
  app.invoiceService.cancelInvoice(cancelledInvoice.id, "اختبار استعادة طبقة المخزون");
  app.invoiceService.createInvoice({
    requestId: "fifo-sale-after-cancel",
    customerId: customer.id,
    items: [{ productId: product.id, quantity: "2", unitPrice: "10" }]
  });

  const state = app.storageService.readState();
  const summary = app.reportService.getSummary("month", new Date(2026, 9, 19, 12));
  assert.deepEqual(state.inventoryEvents.map((event) => event.type), [
    "opening", "invoice_sale", "invoice_cancel", "invoice_sale"
  ]);
  assert.equal(app.inventoryService.getProducts()[0].stockQuantityMilli, 0);
  assert.equal(summary.costOfGoodsSoldCents, 1000);
  assert.equal(summary.profitCents, 1000);
});

test("migrates unsequenced legacy stock without rewriting its historical cost results", () => {
  const app = loadServices();
  app.operationalDateService.setOperationalDate("2026-10-19");
  const product = app.inventoryService.addProduct({
    code: "F-004",
    name: "صنف تاريخي غير مرتب",
    unit: "قطعة",
    purchasePrice: "5",
    salePrice: "10",
    openingQuantity: "1",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "عميل تاريخي" });
  app.invoiceService.createInvoice({
    requestId: "legacy-fifo-invoice",
    customerId: customer.id,
    items: [{ productId: product.id, quantity: "1", unitPrice: "10" }]
  });
  const priorSummary = app.reportService.getSummary("month", new Date(2026, 9, 19, 12));
  const legacyState = app.storageService.readState();
  legacyState.schemaVersion = 9;
  delete legacyState.nextInventorySequence;
  delete legacyState.inventoryEvents;
  delete legacyState.inventoryCostBaseline;
  legacyState.stockMovements.forEach((movement) => {
    delete movement.inventorySequence;
    delete movement.unitCostCents;
  });
  legacyState.invoices.forEach((invoice) => { delete invoice.inventorySequence; });

  const migratedApp = loadServices(JSON.stringify(legacyState));
  migratedApp.operationalDateService.setOperationalDate("2026-10-19");
  const migratedState = migratedApp.storageService.readState();
  const migratedSummary = migratedApp.reportService.getSummary(
    "month", new Date(2026, 9, 19, 12)
  );
  assert.equal(migratedState.schemaVersion, 10);
  assert.equal(migratedState.inventoryEvents.length, 0);
  assert.notEqual(migratedState.inventoryCostBaseline, null);
  assert.equal(migratedState.stockMovements.some((movement) =>
    Number.isSafeInteger(movement.inventorySequence)), false);
  assert.equal(migratedSummary.costOfGoodsSoldCents, priorSummary.costOfGoodsSoldCents);
  assert.equal(migratedSummary.profitCents, priorSummary.profitCents);

  migratedApp.purchaseService.createPurchase({
    requestId: "new-fifo-purchase-after-legacy",
    supplierId: "supplier-company",
    items: [{
      productId: product.id,
      quantity: "1",
      purchasePrice: "20",
      salePrice: "30"
    }],
    paidAmount: "0"
  });
  assert.deepEqual(migratedApp.storageService.readState().inventoryEvents
    .map((event) => event.sequence), [1]);
  const legacyProfitAfterPurchase = migratedApp.reportService.getSummary(
    "month", new Date(2026, 9, 19, 12)
  );
  assert.equal(legacyProfitAfterPurchase.costOfGoodsSoldCents, priorSummary.costOfGoodsSoldCents);
  assert.equal(legacyProfitAfterPurchase.profitCents, priorSummary.profitCents);

  migratedApp.invoiceService.createInvoice({
    requestId: "new-fifo-sale-after-legacy",
    customerId: customer.id,
    items: [{ productId: product.id, quantity: "1", unitPrice: "30" }]
  });
  const allSalesSummary = migratedApp.reportService.getSummary(
    "month", new Date(2026, 9, 19, 12)
  );
  assert.equal(allSalesSummary.costOfGoodsSoldCents,
    priorSummary.costOfGoodsSoldCents + 2000);
});

test("removes cancelled sales and their debt from daily dashboard values", () => {
  const app = loadServices();
  const today = new Date();
  const product = app.inventoryService.addProduct({
    code: "D-003",
    name: "صنف ملغي",
    unit: "قطعة",
    purchasePrice: "1",
    salePrice: "4",
    openingQuantity: "3",
    lowStockThreshold: "0"
  });
  const customer = app.customerService.addCustomer({ name: "عميل فاتورة ملغاة" });
  const invoice = app.invoiceService.createInvoice({
    requestId: "daily-cancelled-invoice",
    customerId: customer.id,
    date: today.toISOString(),
    items: [{ productId: product.id, quantity: "1", unitPrice: "4" }],
    initialPayment: "0"
  });

  assert.equal(app.reportService.getDailySummary(today).salesCents, 400);
  assert.equal(app.reportService.getDailySummary(today).debtCents, 400);
  app.invoiceService.cancelInvoice(invoice.id, "اختبار تحديث لوحة اليوم");
  const summary = app.reportService.getDailySummary(today);
  assert.equal(summary.salesCents, 0);
  assert.equal(summary.debtCents, 0);
});

test("applies a trader's earlier credit to today's legacy ledger balance", () => {
  const app = loadServices();
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const customer = app.customerService.addCustomer({ name: "عميل رصيد دائن" });

  app.storageService.updateState((state) => {
    state.customerEntries.push({
      id: "legacy-credit-entry",
      customerId: customer.id,
      kind: "adjustment",
      amountCents: 0,
      balanceDeltaCents: -500,
      description: "رصيد قديم",
      createdAt: yesterday.toISOString()
    });
    state.customerEntries.push({
      id: "legacy-sale-entry",
      customerId: customer.id,
      kind: "sale",
      amountCents: 800,
      description: "تعامل اليوم",
      sourceId: "legacy-sale",
      createdAt: today.toISOString()
    });
    return state;
  });

  const summary = app.reportService.getDailySummary(today);
  assert.equal(summary.salesCents, 800);
  assert.equal(summary.debtCents, 300);
});

test("calculates cash drawer liquidity and persists the opening balance", () => {
  const app = loadServices();
  app.operationalDateService.setOperationalDate("2026-01-01");
  app.reportService.setCashOpeningBalance("100", "2026-01-01");
  const product = app.inventoryService.addProduct({ code: "CASH-1", name: "نقدية", unit: "قطعة",
    purchasePrice: "1", salePrice: "2", openingQuantity: "10", lowStockThreshold: "0" });
  const customer = app.customerService.addCustomer({ name: "عميل نقدي" });
  app.invoiceService.createInvoice({ customerId: customer.id, date: "2026-01-01T10:00:00.000Z",
    items: [{ productId: product.id, quantity: "1", unitPrice: "2" }], initialPayment: "20",
    paymentMethod: "نقدي", requestId: "cash-liquidity-invoice" });
  assert.equal(app.reportService.getCashLiquidity("2026-01-01").balanceCents, 10200);
  assert.equal(app.reportService.getCashLiquidity("2026-01-02").balanceCents, 10200);
});

test("rolls the cash drawer balance forward on days without movements", () => {
  const app = loadServices();
  app.reportService.setCashOpeningBalance("250", "2026-01-01");
  assert.equal(app.reportService.getCashLiquidity("2026-01-02").balanceCents, 25000);
  assert.equal(app.reportService.getCashLiquidity("2026-01-03").balanceCents, 25000);
});

test("excludes non-cash payments from drawer liquidity", () => {
  const app = loadServices();
  app.reportService.setCashOpeningBalance("100", "2026-01-01");
  const product = app.inventoryService.addProduct({ code: "CASH-2", name: "تحويل", unit: "قطعة",
    purchasePrice: "1", salePrice: "2", openingQuantity: "10", lowStockThreshold: "0" });
  const customer = app.customerService.addCustomer({ name: "عميل تحويل" });
  app.invoiceService.createInvoice({ customerId: customer.id, date: "2026-01-01T10:00:00.000Z",
    items: [{ productId: product.id, quantity: "1", unitPrice: "2" }], initialPayment: "20",
    paymentMethod: "تحويل", requestId: "bank-liquidity-invoice" });
  assert.equal(app.reportService.getCashLiquidity("2026-01-01").balanceCents, 10000);
});
