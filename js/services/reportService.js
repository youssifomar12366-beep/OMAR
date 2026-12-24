(function (global) {
  "use strict";

  var storage = global.PepsiApp.storageService;
  var operationalDate = global.PepsiApp.operationalDateService;

  function addSafe(total, value) {
    var result = total + value;
    if (!Number.isSafeInteger(result)) {
      throw new Error("تعذر حساب ملخص التقرير بدقة؛ تجاوز الإجمالي الحد الآمن.");
    }
    return result;
  }

  function consumeReservedSegments(segments, quantityMilli, fallbackUnitCostCents) {
    var remaining = quantityMilli;
    var costCents = 0;
    var unknownQuantityMilli = 0;
    var estimatedQuantityMilli = 0;
    for (var index = 0; index < segments.length && remaining > 0; index += 1) {
      var segment = segments[index];
      var quantity = Math.min(remaining, segment.quantityMilli);
      var cost = segment.known
        ? (quantity === segment.quantityMilli
          ? segment.costCents
          : Math.round(segment.costCents * quantity / segment.quantityMilli))
        : !Number.isSafeInteger(segment.fallbackUnitCostCents)
          ? 0 : Math.round(quantity * segment.fallbackUnitCostCents / 1000);
      segment.quantityMilli -= quantity;
      segment.costCents -= cost;
      remaining -= quantity;
      if (segment.known || Number.isSafeInteger(segment.fallbackUnitCostCents)) {
        costCents = addSafe(costCents, cost);
        if (!segment.known) {
          estimatedQuantityMilli = addSafe(estimatedQuantityMilli, quantity);
        }
      } else {
        unknownQuantityMilli = addSafe(unknownQuantityMilli, quantity);
      }
    }
    if (remaining > 0) {
      if (Number.isSafeInteger(fallbackUnitCostCents)) {
        costCents = addSafe(costCents, Math.round(remaining * fallbackUnitCostCents / 1000));
        estimatedQuantityMilli = addSafe(estimatedQuantityMilli, remaining);
      } else {
        unknownQuantityMilli = addSafe(unknownQuantityMilli, remaining);
      }
    }
    return {
      costCents: costCents,
      unknownQuantityMilli: unknownQuantityMilli,
      estimatedQuantityMilli: estimatedQuantityMilli
    };
  }

  function periodStart(period, dateKey) {
    var parts = dateKey.split("-").map(Number);
    var year = parts[0];
    var month = parts[1];
    var day = parts[2];
    var startYear = year;
    var startMonth = month;
    var lastDay;
    if (period === "month") {
      startMonth -= 1;
      if (startMonth === 0) {
        startMonth = 12;
        startYear -= 1;
      }
    } else if (period === "year") {
      startYear -= 1;
    } else {
      throw new Error("الفترة المحددة للتقرير غير صالحة.");
    }
    lastDay = new Date(Date.UTC(startYear, startMonth, 0)).getUTCDate();
    return startYear + "-" + String(startMonth).padStart(2, "0") + "-" +
      String(Math.min(day, lastDay)).padStart(2, "0");
  }

  function isInPeriod(value, startDateKey, endDateKey) {
    var dateKey = recordDateKey(value);
    return dateKey >= startDateKey && dateKey <= endDateKey;
  }

  function localDateKey(date) {
    return date.getFullYear() + "-" +
      String(date.getMonth() + 1).padStart(2, "0") + "-" +
      String(date.getDate()).padStart(2, "0");
  }

  function recordDateKey(value) {
    return operationalDate.getOperationalDateKey(value);
  }

  function isOnLocalDate(value, dateKey) {
    return recordDateKey(value) === dateKey;
  }

  function getLegacyDebtForDate(state, dateKey, invoicesById) {
    var entriesByCustomer = Object.create(null);
    var debtCents = 0;

    state.customerEntries.forEach(function (entry, index) {
      var invoice = invoicesById[entry.sourceId];
      var payment;
      var delta;
      if (recordDateKey(entry.createdAt) > dateKey) {
        return;
      }
      if ((entry.kind === "sale" || entry.kind === "sale_void" ||
          entry.kind === "adjustment" || entry.kind === "credit_applied") && invoice) {
        return;
      }
      if (entry.kind === "sale") {
        delta = entry.amountCents;
      } else if (entry.kind === "sale_void" || entry.kind === "payment" ||
          entry.kind === "return") {
        delta = -entry.amountCents;
        if (entry.kind === "payment") {
          payment = state.payments.find(function (candidate) {
            return candidate.id === entry.sourceId;
          });
          if (payment && payment.invoiceId !== null) {
            return;
          }
        }
      } else if (entry.kind === "adjustment") {
        delta = entry.balanceDeltaCents;
      } else {
        return;
      }
      if (!entriesByCustomer[entry.customerId]) {
        entriesByCustomer[entry.customerId] = [];
      }
      entriesByCustomer[entry.customerId].push({
        entry: entry,
        delta: delta,
        order: index
      });
    });

    Object.keys(entriesByCustomer).forEach(function (customerId) {
      var balances = [];
      var creditCents = 0;
      entriesByCustomer[customerId].sort(function (left, right) {
        return recordDateKey(left.entry.createdAt).localeCompare(
          recordDateKey(right.entry.createdAt)
        ) ||
          left.order - right.order;
      }).forEach(function (record) {
        var remaining = Math.abs(record.delta);
        if (record.delta > 0) {
          var creditApplied = Math.min(creditCents, remaining);
          creditCents -= creditApplied;
          remaining -= creditApplied;
          if (remaining > 0) {
            balances.push({
              dateKey: recordDateKey(record.entry.createdAt),
              amountCents: remaining
            });
          }
        } else {
          for (var index = 0; index < balances.length && remaining > 0; index += 1) {
            var applied = Math.min(remaining, balances[index].amountCents);
            balances[index].amountCents -= applied;
            remaining -= applied;
          }
          creditCents = addSafe(creditCents, remaining);
        }
      });
      balances.forEach(function (balance) {
        if (balance.dateKey === dateKey) {
          debtCents = addSafe(debtCents, balance.amountCents);
        }
      });
    });
    return debtCents;
  }

  function getDailySummary(nowValue) {
    var state = storage.readState();
    var operationalDateKey = operationalDate.getOperationalDate();
    var now = nowValue ? new Date(nowValue) : null;
    var dateKey;
    var summary = {
      dateKey: "",
      salesCents: 0,
      collectionsCents: 0,
      debtCents: 0,
      expensesCents: 0,
      profitCents: 0,
      bonusesCents: 0,
      tripCount: 0,
      hasUncostedSales: false,
      hasEstimatedCost: false
    };
    var invoicesById = Object.create(null);
    var invoiceCost;
    var expenseRepaymentsCents = 0;

    if (nowValue && !Number.isFinite(now.getTime())) {
      throw new Error("تاريخ التقرير غير صالح.");
    }
    dateKey = nowValue ? localDateKey(now) : operationalDateKey;
    if (!dateKey) {
      throw new Error("حدد التاريخ التشغيلي قبل عرض التقارير.");
    }
    summary.dateKey = dateKey;
    state.invoices.forEach(function (invoice) {
      invoicesById[invoice.id] = invoice;
    });
    invoiceCost = calculateCostOfGoodsSold(state);

    state.invoices.forEach(function (invoice) {
      var cost;
      var paidCents;
      var creditAppliedCents;
      var invoicePayments;
      if (invoice.status !== "posted") {
        return;
      }
      if (isOnLocalDate(invoice.date, dateKey)) {
        summary.salesCents = addSafe(summary.salesCents, invoice.totalCents);
        cost = invoiceCost[invoice.id];
        if (!cost || cost.unknownQuantityMilli > 0) {
          summary.hasUncostedSales = true;
        }
        if (cost) {
          summary.hasEstimatedCost = summary.hasEstimatedCost ||
            cost.estimatedQuantityMilli > 0;
          summary.profitCents = addSafe(summary.profitCents,
            invoice.totalCents - cost.costCents);
        }
      }
      if (isOnLocalDate(invoice.date, dateKey)) {
        invoicePayments = state.payments.filter(function (payment) {
          return payment.invoiceId === invoice.id &&
            recordDateKey(payment.createdAt) <= dateKey;
        });
        paidCents = invoicePayments.reduce(function (total, payment) {
          return addSafe(total, payment.amountCents);
        }, 0);
        creditAppliedCents = state.customerEntries.reduce(function (total, entry) {
          return entry.kind === "credit_applied" && entry.sourceId === invoice.id &&
            recordDateKey(entry.createdAt) <= dateKey
            ? addSafe(total, entry.amountCents) : total;
        }, 0);
        summary.debtCents = addSafe(summary.debtCents,
          Math.max(0, invoice.totalCents - paidCents - creditAppliedCents));
      }
    });

    state.customerEntries.forEach(function (entry) {
      if ((entry.kind !== "sale" && entry.kind !== "sale_void" && entry.kind !== "return") ||
          (entry.kind === "sale" && invoicesById[entry.sourceId]) ||
          (entry.kind === "sale_void" && invoicesById[entry.sourceId]) ||
          !isOnLocalDate(entry.createdAt, dateKey)) {
        return;
      }
      summary.salesCents = addSafe(summary.salesCents, entry.kind === "sale"
        ? entry.amountCents : -entry.amountCents);
      summary.hasUncostedSales = true;
    });
    summary.debtCents = addSafe(summary.debtCents,
      getLegacyDebtForDate(state, dateKey, invoicesById));

    state.payments.forEach(function (payment) {
      var invoice = invoicesById[payment.invoiceId];
      if (invoice && invoice.tripId && invoice.status === "posted" &&
          isOnLocalDate(payment.createdAt, dateKey)) {
        summary.collectionsCents = addSafe(summary.collectionsCents, payment.amountCents);
      }
    });
    state.customerEntries.forEach(function (entry) {
      var invoice = invoicesById[entry.sourceId];
      if (entry.kind === "adjustment" && entry.balanceDeltaCents < 0 &&
          invoice && invoice.tripId && invoice.status === "posted" &&
          isOnLocalDate(entry.createdAt, dateKey)) {
        summary.collectionsCents = addSafe(summary.collectionsCents, -entry.balanceDeltaCents);
      }
    });

    state.trips.forEach(function (trip) {
      if ((trip.operationalDate || recordDateKey(trip.dateTime)) === dateKey) {
        summary.tripCount = addSafe(summary.tripCount, 1);
      }
    });

    state.expenseTransactions.forEach(function (transaction) {
      if (!isOnLocalDate(transaction.createdAt, dateKey)) {
        return;
      }
      if (transaction.type === "taken") {
        summary.expensesCents = addSafe(summary.expensesCents, transaction.amountCents);
      } else if (transaction.type === "repaid") {
        expenseRepaymentsCents = addSafe(expenseRepaymentsCents, transaction.amountCents);
      }
    });

    state.bonusTransactions.forEach(function (bonus) {
      if (isOnLocalDate(bonus.createdAt, dateKey)) {
        summary.bonusesCents = addSafe(summary.bonusesCents,
          Number.isSafeInteger(bonus.profitCents) ? bonus.profitCents : bonus.amountCents);
      }
    });

    summary.profitCents = addSafe(summary.profitCents, summary.bonusesCents);
    summary.profitCents = addSafe(summary.profitCents,
      -summary.expensesCents + expenseRepaymentsCents);
    if (summary.hasUncostedSales) {
      summary.profitCents = null;
    }
    return summary;
  }

  function consumeLots(lots, quantityMilli, fallbackUnitCostCents) {
    var remaining = quantityMilli;
    var costCents = 0;
    var unknownQuantityMilli = 0;
    var estimatedQuantityMilli = 0;
    var segments = [];

    for (var index = 0; index < lots.length && remaining > 0; index += 1) {
      var lot = lots[index];
      var quantity;
      var cost;
      if (lot.remainingMilli <= 0) {
        continue;
      }
      quantity = Math.min(remaining, lot.remainingMilli);
      cost = lot.known
        ? (quantity === lot.remainingMilli
          ? lot.remainingCostCents
          : Math.round(lot.remainingCostCents * quantity / lot.remainingMilli))
        : !Number.isSafeInteger(lot.fallbackUnitCostCents)
          ? 0 : Math.round(quantity * lot.fallbackUnitCostCents / 1000);
      lot.remainingMilli -= quantity;
      if (lot.known) {
        lot.remainingCostCents -= cost;
      }
      remaining -= quantity;
      if (lot.known || Number.isSafeInteger(lot.fallbackUnitCostCents)) {
        costCents = addSafe(costCents, cost);
        if (!lot.known) {
          estimatedQuantityMilli = addSafe(estimatedQuantityMilli, quantity);
        }
      } else {
        unknownQuantityMilli = addSafe(unknownQuantityMilli, quantity);
      }
      segments.push({
        lot: lot,
        quantityMilli: quantity,
        costCents: cost,
        known: lot.known,
        fallbackUnitCostCents: lot.fallbackUnitCostCents
      });
    }

    if (remaining > 0) {
      if (Number.isSafeInteger(fallbackUnitCostCents)) {
        costCents = addSafe(costCents, Math.round(remaining * fallbackUnitCostCents / 1000));
        estimatedQuantityMilli = addSafe(estimatedQuantityMilli, remaining);
      } else {
        unknownQuantityMilli = addSafe(unknownQuantityMilli, remaining);
      }
      segments.push({
        lot: null,
        quantityMilli: remaining,
        costCents: Number.isSafeInteger(fallbackUnitCostCents)
          ? Math.round(remaining * fallbackUnitCostCents / 1000) : 0,
        known: false,
        fallbackUnitCostCents: Number.isSafeInteger(fallbackUnitCostCents)
          ? fallbackUnitCostCents : null
      });
    }
    return {
      segments: segments,
      costCents: costCents,
      unknownQuantityMilli: unknownQuantityMilli,
      estimatedQuantityMilli: estimatedQuantityMilli
    };
  }

  function restoreSegments(lots, segments, quantityMilli) {
    var remaining = quantityMilli;
    for (var index = segments.length - 1; index >= 0 && remaining > 0; index -= 1) {
      var segment = segments[index];
      var quantity = Math.min(remaining, segment.quantityMilli);
      var cost = segment.known
        ? (quantity === segment.quantityMilli
          ? segment.costCents
          : Math.round(segment.costCents * quantity / segment.quantityMilli))
        : !Number.isSafeInteger(segment.fallbackUnitCostCents)
          ? 0 : Math.round(quantity * segment.fallbackUnitCostCents / 1000);
      if (segment.lot) {
        segment.lot.remainingMilli += quantity;
        if (segment.known) {
          segment.lot.remainingCostCents += cost;
        }
      } else {
        lots.push({
          remainingMilli: quantity,
          remainingCostCents: 0,
          known: false,
          fallbackUnitCostCents: segment.fallbackUnitCostCents
        });
      }
      segment.quantityMilli -= quantity;
      segment.costCents -= cost;
      remaining -= quantity;
    }
    if (remaining > 0) {
      lots.push({
        remainingMilli: remaining,
        remainingCostCents: 0,
        known: false,
        fallbackUnitCostCents: null
      });
    }
  }

  function calculateCostOfGoodsSold(state) {
    var events = [];
    var lotsByProduct = Object.create(null);
    var tripLots = Object.create(null);
    var resultByInvoice = Object.create(null);
    var currentPurchasePrices = Object.create(null);
    var legacyPurchasePrices = Object.create(null);
    var sequence = 0;

    state.products.forEach(function (product) {
      currentPurchasePrices[product.id] = Number.isSafeInteger(product.purchasePriceCents)
        ? product.purchasePriceCents : null;
      legacyPurchasePrices[product.id] = currentPurchasePrices[product.id];
    });
    if (state.inventoryCostBaseline) {
      state.inventoryCostBaseline.items.forEach(function (item) {
        legacyPurchasePrices[item.productId] = item.unitCostCents;
      });
    }

    function addEvent(date, type, data) {
      events.push({ date: date, type: type, data: data, sequence: sequence });
      sequence += 1;
    }

    state.purchases.forEach(function (purchase) {
      if (Number.isSafeInteger(purchase.inventorySequence)) {
        return;
      }
      purchase.items.forEach(function (item) {
        addEvent(purchase.createdAt, "purchase", {
          productId: item.productId,
          quantityMilli: item.quantityMilli,
          costCents: item.totalCents
        });
      });
    });

    state.stockMovements.forEach(function (movement) {
      if (Number.isSafeInteger(movement.inventorySequence)) {
        return;
      }
      if (movement.type === "purchase_receipt" || movement.type === "invoice_sale" ||
          movement.type === "invoice_cancel") {
        return;
      }
      if (movement.type === "trip_issue" || movement.type === "trip_replenishment") {
        addEvent(movement.createdAt, "trip_issue", {
          productId: movement.productId,
          tripId: movement.sourceId,
          quantityMilli: -movement.quantityMilli
        });
      } else if (movement.type === "trip_return") {
        addEvent(movement.createdAt, "trip_return", {
          productId: movement.productId,
          tripId: movement.sourceId,
          quantityMilli: movement.quantityMilli
        });
      } else if (movement.quantityMilli > 0) {
        addEvent(movement.createdAt, "unknown_receipt", {
          productId: movement.productId,
          quantityMilli: movement.quantityMilli
        });
      }
    });

    var legacyTripIdsWithIssueMovements = Object.create(null);
    state.stockMovements.forEach(function (movement) {
      if (!Number.isSafeInteger(movement.inventorySequence) &&
          (movement.type === "trip_issue" || movement.type === "trip_replenishment") &&
          movement.sourceId) {
        legacyTripIdsWithIssueMovements[movement.sourceId] = true;
      }
    });
    state.trips.forEach(function (trip) {
      if (Number.isSafeInteger(trip.inventorySequence) || legacyTripIdsWithIssueMovements[trip.id]) {
        return;
      }
      trip.items.forEach(function (line) {
        if (line.quantityMilli > 0) {
          addEvent(trip.operationalDate || trip.createdAt || trip.dateTime, "trip_issue", {
            productId: line.productId,
            tripId: trip.id,
            quantityMilli: -line.quantityMilli
          });
        }
      });
    });
    state.invoices.forEach(function (invoice) {
      if (invoice.status !== "posted") {
        return;
      }
      var linkedTrip = invoice.tripId
        ? state.trips.find(function (trip) { return trip.id === invoice.tripId; })
        : null;
      if (!Number.isSafeInteger(invoice.inventorySequence) ||
          (linkedTrip && !Number.isSafeInteger(linkedTrip.inventorySequence))) {
        addEvent(invoice.createdAt, "sale", invoice);
      }
    });

    events.sort(function (left, right) {
      return recordDateKey(left.date).localeCompare(recordDateKey(right.date)) ||
        left.sequence - right.sequence;
    }).forEach(function (event) {
      var data = event.data;
      var lots;
      if (event.type !== "sale") {
        lots = lotsByProduct[data.productId] || (lotsByProduct[data.productId] = []);
      }
      if (event.type === "purchase") {
        lots.push({
          remainingMilli: data.quantityMilli,
          remainingCostCents: data.costCents,
          known: true,
          fallbackUnitCostCents: null
        });
      } else if (event.type === "unknown_receipt") {
        lots.push({
          remainingMilli: data.quantityMilli,
          remainingCostCents: 0,
          known: false,
          fallbackUnitCostCents: legacyPurchasePrices[data.productId] === undefined
            ? null : legacyPurchasePrices[data.productId]
        });
      } else if (event.type === "trip_issue") {
        var issue = consumeLots(lots, data.quantityMilli,
          legacyPurchasePrices[data.productId]);
        var tripKey = data.tripId + "|" + data.productId;
        (tripLots[tripKey] || (tripLots[tripKey] = [])).push.apply(
          tripLots[tripKey], issue.segments
        );
      } else if (event.type === "trip_return") {
        var returnKey = data.tripId + "|" + data.productId;
        var returnSegments = tripLots[returnKey] || [];
        restoreSegments(lots, returnSegments, data.quantityMilli);
      } else if (event.type === "sale") {
        var invoiceCostCents = 0;
        var unknownQuantityMilli = 0;
        var estimatedQuantityMilli = 0;
        data.items.forEach(function (line) {
          var consumed;
          if (data.tripId) {
            var saleKey = data.tripId + "|" + line.productId;
            var reserved = tripLots[saleKey] || [];
            consumed = consumeReservedSegments(reserved, line.quantityMilli,
              legacyPurchasePrices[line.productId]);
            tripLots[saleKey] = reserved.filter(function (segment) {
              return segment.quantityMilli > 0;
            });
          } else {
            consumed = consumeLots(lotsByProduct[line.productId] ||
              (lotsByProduct[line.productId] = []), line.quantityMilli,
            legacyPurchasePrices[line.productId]);
          }
          invoiceCostCents = addSafe(invoiceCostCents, consumed.costCents);
          unknownQuantityMilli = addSafe(unknownQuantityMilli, consumed.unknownQuantityMilli);
          estimatedQuantityMilli = addSafe(estimatedQuantityMilli, consumed.estimatedQuantityMilli);
        });
        resultByInvoice[data.id] = {
          costCents: invoiceCostCents,
          unknownQuantityMilli: unknownQuantityMilli,
          estimatedQuantityMilli: estimatedQuantityMilli
        };
      }
    });
    var sequencedCosts = calculateSequencedCostOfGoodsSold(state, currentPurchasePrices);
    Object.keys(sequencedCosts).forEach(function (invoiceId) {
      resultByInvoice[invoiceId] = sequencedCosts[invoiceId];
    });
    return resultByInvoice;
  }

  function calculateSequencedCostOfGoodsSold(state, currentPurchasePrices) {
    var resultByInvoice = Object.create(null);
    var lotsByProduct = Object.create(null);
    var tripLots = Object.create(null);
    var invoiceSegments = Object.create(null);

    if (state.inventoryEvents.length === 0) {
      return resultByInvoice;
    }
    if (!state.inventoryCostBaseline) {
      throw new Error("تعذر حساب تكلفة المخزون؛ لا يوجد رصيد افتتاحي لتسلسل الحركات.");
    }
    state.inventoryCostBaseline.items.forEach(function (item) {
      lotsByProduct[item.productId] = [{
        remainingMilli: item.quantityMilli,
        remainingCostCents: 0,
        known: false,
        fallbackUnitCostCents: item.unitCostCents
      }];
    });

    function productLots(productId) {
      return lotsByProduct[productId] || (lotsByProduct[productId] = []);
    }

    function addReceipt(productId, quantityMilli, unitCostCents, costCents) {
      productLots(productId).push({
        remainingMilli: quantityMilli,
        remainingCostCents: Number.isSafeInteger(costCents) ? costCents : 0,
        known: Number.isSafeInteger(costCents),
        fallbackUnitCostCents: Number.isSafeInteger(costCents)
          ? null : unitCostCents
      });
    }

    state.inventoryEvents.forEach(function (event) {
      var trip;
      var invoice;
      var movement;

      if (event.type === "purchase") {
        var purchase = state.purchases.find(function (item) {
          return item.id === event.sourceId &&
            item.inventorySequence === event.sequence;
        });
        if (!purchase) {
          throw new Error("تعذر مطابقة تسلسل حركة الشراء مع الطلبية المحفوظة.");
        }
        purchase.items.forEach(function (item) {
          addReceipt(item.productId, item.quantityMilli, null, item.totalCents);
        });
      } else if (event.type === "opening" || event.type === "stock_replenishment") {
        movement = state.stockMovements.find(function (item) {
          return item.id === event.sourceId &&
            item.inventorySequence === event.sequence;
        });
        if (!movement) {
          throw new Error("تعذر مطابقة تسلسل حركة الوارد مع حركة المخزون.");
        }
        addReceipt(
          movement.productId,
          movement.quantityMilli,
          movement.unitCostCents,
          null
        );
      } else if (event.type === "trip_issue") {
        trip = state.trips.find(function (item) {
          return item.id === event.sourceId && item.inventorySequence === event.sequence;
        });
        if (!trip) {
          throw new Error("تعذر مطابقة تسلسل تحميل الطلعة.");
        }
        trip.items.forEach(function (line) {
          if (line.quantityMilli <= 0) {
            return;
          }
          var issue = consumeLots(productLots(line.productId), line.quantityMilli,
            currentPurchasePrices[line.productId]);
          var tripKey = trip.id + "|" + line.productId;
          (tripLots[tripKey] || (tripLots[tripKey] = [])).push.apply(
            tripLots[tripKey], issue.segments
          );
        });
      } else if (event.type === "trip_replenishment") {
        var replenishment = null;
        state.trips.some(function (candidate) {
          replenishment = candidate.replenishments.find(function (item) {
            return item.id === event.sourceId &&
              item.inventorySequence === event.sequence;
          }) || null;
          if (replenishment) {
            trip = candidate;
            return true;
          }
          return false;
        });
        if (!replenishment) {
          throw new Error("تعذر مطابقة تسلسل تزويدة الطلعة.");
        }
        var replenishmentIssue = consumeLots(
          productLots(replenishment.productId),
          replenishment.quantityMilli,
          currentPurchasePrices[replenishment.productId]
        );
        var replenishmentKey = trip.id + "|" + replenishment.productId;
        (tripLots[replenishmentKey] || (tripLots[replenishmentKey] = [])).push.apply(
          tripLots[replenishmentKey], replenishmentIssue.segments
        );
      } else if (event.type === "trip_return") {
        trip = state.trips.find(function (item) {
          return item.returnRecord && item.returnRecord.id === event.sourceId &&
            item.returnRecord.inventorySequence === event.sequence;
        });
        if (!trip) {
          throw new Error("تعذر مطابقة تسلسل مرتجع الطلعة.");
        }
        trip.returnRecord.items.forEach(function (item) {
          var returnKey = trip.id + "|" + item.productId;
          restoreSegments(
            productLots(item.productId),
            tripLots[returnKey] || [],
            item.quantityMilli
          );
        });
      } else if (event.type === "invoice_sale") {
        invoice = state.invoices.find(function (item) {
          return item.id === event.sourceId &&
            item.inventorySequence === event.sequence;
        });
        if (!invoice) {
          throw new Error("تعذر مطابقة تسلسل البيع مع الفاتورة.");
        }
        if (invoice.tripId) {
          var legacyTrip = state.trips.find(function (trip) { return trip.id === invoice.tripId; });
          if (legacyTrip && !Number.isSafeInteger(legacyTrip.inventorySequence)) {
            return;
          }
        }
        var invoiceCostCents = 0;
        var unknownQuantityMilli = 0;
        var estimatedQuantityMilli = 0;
        invoiceSegments[invoice.id] = Object.create(null);
        invoice.items.forEach(function (line) {
          var consumed;
          if (invoice.tripId) {
            var saleKey = invoice.tripId + "|" + line.productId;
            var reserved = tripLots[saleKey] || [];
            var linkedTrip = state.trips.find(function (item) {
              return item.id === invoice.tripId;
            });
            consumed = consumeReservedSegments(reserved, line.quantityMilli,
              linkedTrip && Number.isSafeInteger(linkedTrip.inventorySequence)
                ? currentPurchasePrices[line.productId] : null);
            tripLots[saleKey] = reserved.filter(function (segment) {
              return segment.quantityMilli > 0;
            });
          } else {
            consumed = consumeLots(productLots(line.productId), line.quantityMilli,
              currentPurchasePrices[line.productId]);
            invoiceSegments[invoice.id][line.productId] = consumed.segments;
          }
          invoiceCostCents = addSafe(invoiceCostCents, consumed.costCents);
          unknownQuantityMilli = addSafe(unknownQuantityMilli, consumed.unknownQuantityMilli);
          estimatedQuantityMilli = addSafe(
            estimatedQuantityMilli, consumed.estimatedQuantityMilli
          );
        });
        resultByInvoice[invoice.id] = {
          costCents: invoiceCostCents,
          unknownQuantityMilli: unknownQuantityMilli,
          estimatedQuantityMilli: estimatedQuantityMilli
        };
      } else if (event.type === "invoice_cancel") {
        invoice = state.invoices.find(function (item) {
          return item.id === event.sourceId && item.cancellation &&
            item.cancellation.inventorySequence === event.sequence;
        });
        if (!invoice) {
          throw new Error("تعذر مطابقة تسلسل إلغاء الفاتورة.");
        }
        if (Number.isSafeInteger(invoice.inventorySequence)) {
          invoice.items.forEach(function (line) {
            var invoiceKey = invoice.id;
            var segments = invoiceSegments[invoiceKey] &&
              invoiceSegments[invoiceKey][line.productId];
            if (!segments) {
              throw new Error("تعذر استعادة تكلفة أصناف الفاتورة الملغاة.");
            }
            restoreSegments(productLots(line.productId), segments, line.quantityMilli);
          });
        } else {
          state.stockMovements.filter(function (item) {
            return item.type === "invoice_cancel" &&
              item.inventorySequence === event.sequence;
          }).forEach(function (item) {
            addReceipt(item.productId, item.quantityMilli, item.unitCostCents, null);
          });
        }
        resultByInvoice[invoice.id] = {
          costCents: 0,
          unknownQuantityMilli: 0,
          estimatedQuantityMilli: 0
        };
      }
    });
    return resultByInvoice;
  }

  function getSummary(period, nowValue) {
    var state = storage.readState();
    var endDateKey = nowValue
      ? recordDateKey(nowValue) : operationalDate.getOperationalDate();
    var startDateKey;
    var summary = {
      period: period,
      start: null,
      end: endDateKey,
      purchasesCents: 0,
      salesCents: 0,
      expensesCents: 0,
      bonusesCents: 0,
      companyPaymentsCents: 0,
      costOfGoodsSoldCents: 0,
      profitCents: null,
      hasUncostedSales: false,
      hasEstimatedCost: false
    };
    var invoicesById = Object.create(null);
    var invoiceCost;
    var hasSalesRecords = false;
    var expenseRepaymentsCents = 0;

    if (!endDateKey) {
      throw new Error("تاريخ التقرير غير صالح.");
    }
    startDateKey = periodStart(period, endDateKey);
    summary.start = startDateKey;

    state.invoices.forEach(function (invoice) {
      invoicesById[invoice.id] = true;
    });
    invoiceCost = calculateCostOfGoodsSold(state);

    state.purchases.forEach(function (purchase) {
      if (!isInPeriod(purchase.createdAt, startDateKey, endDateKey)) {
        return;
      }
      summary.purchasesCents = addSafe(summary.purchasesCents, purchase.totalCents);
      summary.companyPaymentsCents = addSafe(summary.companyPaymentsCents, purchase.paidCents);
    });
    state.companyPayments.forEach(function (payment) {
      if (isInPeriod(payment.createdAt, startDateKey, endDateKey)) {
        summary.companyPaymentsCents = addSafe(summary.companyPaymentsCents, payment.amountCents);
      }
    });

    state.invoices.forEach(function (invoice) {
      var cost;
      if (invoice.status !== "posted" || !isInPeriod(invoice.date, startDateKey, endDateKey)) {
        return;
      }
      hasSalesRecords = true;
      summary.salesCents = addSafe(summary.salesCents, invoice.totalCents);
      cost = invoiceCost[invoice.id];
      if (!cost || cost.unknownQuantityMilli > 0) {
        summary.hasUncostedSales = true;
      }
      if (cost) {
        summary.costOfGoodsSoldCents = addSafe(summary.costOfGoodsSoldCents, cost.costCents);
        summary.hasEstimatedCost = summary.hasEstimatedCost || cost.estimatedQuantityMilli > 0;
      }
    });

    state.customerEntries.forEach(function (entry) {
      if ((entry.kind !== "sale" && entry.kind !== "sale_void" && entry.kind !== "return") ||
          (entry.kind === "sale" && invoicesById[entry.sourceId]) ||
          (entry.kind === "sale_void" && invoicesById[entry.sourceId]) ||
          !isInPeriod(entry.createdAt, startDateKey, endDateKey)) {
        return;
      }
      hasSalesRecords = true;
      summary.salesCents = addSafe(summary.salesCents, entry.kind === "sale"
        ? entry.amountCents : -entry.amountCents);
      if (entry.kind === "sale") {
        summary.hasUncostedSales = true;
        summary.hasEstimatedCost = true;
      } else if (entry.kind === "return" || !invoicesById[entry.sourceId]) {
        summary.hasUncostedSales = true;
        summary.hasEstimatedCost = true;
      }
    });

    state.expenseTransactions.forEach(function (transaction) {
      if (!isInPeriod(transaction.createdAt, startDateKey, endDateKey)) {
        return;
      }
      if (transaction.type === "taken") {
        summary.expensesCents = addSafe(summary.expensesCents, transaction.amountCents);
      } else if (transaction.type === "repaid") {
        expenseRepaymentsCents = addSafe(expenseRepaymentsCents, transaction.amountCents);
      }
    });

    state.bonusTransactions.forEach(function (bonus) {
      if (isInPeriod(bonus.createdAt, startDateKey, endDateKey)) {
        summary.bonusesCents = addSafe(summary.bonusesCents,
          Number.isSafeInteger(bonus.profitCents) ? bonus.profitCents : bonus.amountCents);
      }
    });

    summary.profitCents = summary.salesCents - summary.costOfGoodsSoldCents -
      summary.expensesCents + expenseRepaymentsCents + summary.bonusesCents;
    if (!Number.isSafeInteger(summary.profitCents)) {
      throw new Error("تعذر حساب صافي الربح بدقة.");
    }
    if (summary.hasUncostedSales) {
      summary.profitCents = null;
    }
    summary.hasSalesRecords = hasSalesRecords;
    return summary;
  }

  function parseCashAmount(value) {
    var text = String(value === null || typeof value === "undefined" ? "" : value)
      .trim().replace(/,/g, "");
    if (!/^\d+(?:\.\d{1,2})?$/.test(text)) {
      throw new Error("أدخل رصيدًا نقديًا صحيحًا.");
    }
    var parts = text.split(".");
    var cents = Number(parts[0]) * 100 + Number((parts[1] || "0").padEnd(2, "0"));
    if (!Number.isSafeInteger(cents)) {
      throw new Error("الرصيد النقدي يتجاوز الحد المسموح.");
    }
    return cents;
  }

  function isCashMethod(method) {
    var normalized = String(method || "")
      .replace(/[\u064b-\u065f]/g, "")
      .replace(/\s/g, "")
      .toLowerCase();
    return normalized.indexOf("نقد") !== -1 || normalized === "cash";
  }

  function setCashOpeningBalance(amount, dateKey) {
    var cents = parseCashAmount(amount);
    var selectedDate = dateKey || operationalDate.getOperationalDate();
    if (!selectedDate || !/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
      throw new Error("حدد التاريخ التشغيلي لبدء رصيد الدرج.");
    }
    return storage.updateState(function (state) {
      state.cashOpeningBalanceCents = cents;
      state.cashOpeningBalanceDate = selectedDate;
      return state;
    });
  }

  function getCashLiquidity(dateKey) {
    var state = storage.readState();
    var targetDate = dateKey || operationalDate.getOperationalDate();
    var openingCents = state.cashOpeningBalanceCents;
    var openingDate = state.cashOpeningBalanceDate;
    var resultCents = 0;
    var movements = [];
    var invoicesById = Object.create(null);

    if (!targetDate) {
      throw new Error("حدد التاريخ التشغيلي قبل عرض سيولة الدرج.");
    }
    if (openingCents === null) {
      return { balanceCents: null, openingBalanceCents: null, openingDate: null };
    }
    if (!Number.isSafeInteger(openingCents) || !openingDate || openingDate > targetDate) {
      throw new Error("بيانات رصيد الدرج الافتتاحي غير صالحة.");
    }

    resultCents = openingCents;
    state.invoices.forEach(function (invoice) {
      invoicesById[invoice.id] = invoice;
    });

    (state.payments || []).forEach(function (payment) {
      var invoice = invoicesById[payment.invoiceId];
      if (!isCashMethod(payment.method) || !Number.isSafeInteger(payment.amountCents) ||
          payment.creditOnly === true || recordDateKey(payment.createdAt) < openingDate ||
          recordDateKey(payment.createdAt) > targetDate ||
          (payment.invoiceId && !invoice) ||
          (invoice && (invoice.tripId || invoice.status !== "posted"))) {
        return;
      }
      movements.push({ date: recordDateKey(payment.createdAt), inflow: payment.amountCents });
    });

    (state.trips || []).forEach(function (trip) {
      if (trip.status !== "returned" || !trip.returnRecord ||
          !Number.isSafeInteger(trip.returnRecord.cashReturnedCents)) {
        return;
      }
      var returnDate = recordDateKey(trip.returnRecord.createdAt || trip.date);
      if (returnDate >= openingDate && returnDate <= targetDate) {
        movements.push({ date: returnDate, inflow: trip.returnRecord.cashReturnedCents });
      }
    });

    (state.expenseTransactions || []).forEach(function (transaction) {
      var date = recordDateKey(transaction.createdAt);
      if (date < openingDate || date > targetDate || !Number.isSafeInteger(transaction.amountCents)) {
        return;
      }
      if (transaction.type === "taken") {
        movements.push({ date: date, outflow: transaction.amountCents });
      } else if (transaction.type === "repaid") {
        movements.push({ date: date, inflow: transaction.amountCents });
      }
    });

    (state.purchases || []).forEach(function (purchase) {
      var date = recordDateKey(purchase.createdAt);
      if (date >= openingDate && date <= targetDate &&
          Number.isSafeInteger(purchase.paidCents) && purchase.paidCents > 0) {
        movements.push({ date: date, outflow: purchase.paidCents });
      }
    });

    (state.companyPayments || []).forEach(function (payment) {
      var date = recordDateKey(payment.createdAt);
      if (date >= openingDate && date <= targetDate &&
          Number.isSafeInteger(payment.amountCents) && payment.amountCents > 0) {
        movements.push({ date: date, outflow: payment.amountCents });
      }
    });

    movements.sort(function (left, right) { return left.date.localeCompare(right.date); });
    movements.forEach(function (movement) {
      resultCents = addSafe(resultCents, movement.inflow || 0);
      resultCents = addSafe(resultCents, -(movement.outflow || 0));
    });
    return {
      balanceCents: resultCents,
      openingBalanceCents: openingCents,
      openingDate: openingDate
    };
  }

  global.PepsiApp.reportService = {
    getSummary: getSummary,
    getDailySummary: getDailySummary,
    getCashLiquidity: getCashLiquidity,
    setCashOpeningBalance: setCashOpeningBalance
  };
}(window));
