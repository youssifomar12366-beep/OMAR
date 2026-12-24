(function (global) {
  "use strict";

  var storage = global.PepsiApp.storageService;
  var operationalDate = global.PepsiApp.operationalDateService;
  var purchaseService = global.PepsiApp.purchaseService;
  var idCounter = 0;

  function requireText(value, label) {
    var text = typeof value === "string" ? value.trim() : "";
    if (!text) {
      throw new Error("أدخل " + label + ".");
    }
    return text;
  }

  function parseAmount(value) {
    if (value === null || typeof value === "undefined" ||
        (typeof value === "string" && value.trim() === "")) {
      throw new Error("أدخل مبلغ السداد للشركة.");
    }
    var amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0 ||
        Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001 ||
        !Number.isSafeInteger(Math.round(amount * 100))) {
      throw new Error("يجب أن يكون مبلغ السداد موجبًا وصحيحًا وبحد أقصى منزلتين عشريتين.");
    }
    return Math.round(amount * 100);
  }

  function createId(state) {
    var id;
    var exists;
    do {
      idCounter += 1;
      id = "company-payment-" + Date.now().toString(36) + "-" +
        Math.floor(Math.random() * 0xFFFFFF).toString(36) + "-" + idCounter.toString(36);
      exists = state.products.concat(state.stockMovements, state.vehicles, state.drivers,
        state.trips, state.customers, state.customerEntries, state.invoices,
        state.payments, state.purchases, state.expensePeople, state.expenseTransactions,
        state.bonusTransactions, state.companyPayments).some(function (record) {
        return record.id === id;
      });
    } while (exists);
    return id;
  }

  function createPayment(input) {
    var amountCents = parseAmount(input && input.amount);
    var notes = typeof input.notes === "string" ? input.notes.trim() : "";
    var requestFingerprint = storage.getRequestFingerprint([amountCents, notes]);
    var paymentId = "";
    var updatedState = storage.updateState(function (state) {
      var requestId = requireText(input && input.requestId, "معرف سداد الشركة");
      var existing = state.companyPayments.find(function (payment) {
        return payment.requestId === requestId;
      });
      var outstandingCents = purchaseService.getOutstandingBalance(state);
      if (existing) {
        if (existing.amountCents !== amountCents ||
            (existing.requestFingerprint && existing.requestFingerprint !== requestFingerprint) ||
            (existing.notes || "") !== notes) {
          throw new Error("معرف سداد الشركة مستخدم ببيانات مختلفة.");
        }
        paymentId = existing.id;
        return state;
      }
      if (amountCents > outstandingCents) {
        throw new Error("مبلغ السداد يتجاوز المديونية المستحقة للشركة.");
      }
      var payment = {
        id: createId(state),
        requestId: requestId,
        requestFingerprint: requestFingerprint,
        amountCents: amountCents,
        notes: notes,
        createdAt: operationalDate.getOperationalTimestamp()
      };
      state.companyPayments.push(payment);
      paymentId = payment.id;
      return state;
    });
    return updatedState.companyPayments.find(function (payment) {
      return payment.id === paymentId;
    });
  }

  function getPayments() {
    return storage.readState().companyPayments.map(function (payment, index) {
      return { payment: payment, index: index };
    }).sort(function (left, right) {
      return operationalDate.getOperationalDateKey(right.payment.createdAt).localeCompare(
        operationalDate.getOperationalDateKey(left.payment.createdAt)
      ) || right.index - left.index;
    }).map(function (entry) {
      return entry.payment;
    });
  }

  global.PepsiApp.companyPaymentService = {
    createPayment: createPayment,
    getPayments: getPayments
  };
}(window));
