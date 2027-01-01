"""Regression tests using the recorded observations, including deliberately damaged copies."""
from hashlib import sha256
import unittest

from check_results import HASH, check_figures, reconcile
from phase10 import economics

from phase14 import PUBLISHED, controls, failure_cost, load, metrics, performance, wilson


class Phase14Tests(unittest.TestCase):
    def test_settlement_with_payment_references(self):
        directory = PUBLISHED.parent / "results-settlement"
        raw = directory / "economics.json"
        data = load(raw)
        summary = load(directory / "summary.json")
        self.assertEqual(summary["sha256"], sha256(raw.read_bytes()).hexdigest())
        for key in ("chainId", "amount", "generatedAt"):
            self.assertEqual(summary[key], data[key])
        reconcile(summary["economics"], economics(data), "settlement outcomes")
        reconcile(summary["costs"], failure_cost(data), "failure estimates")
        reviewed = [r["result"] for r in data["rows"] if r["arm"] == "upfront" and r["scenario"] != "timeout"]
        self.assertEqual(len({r["paymentRef"] for r in reviewed}), 30)
        for row in reviewed:
            self.assertRegex(row["paymentRef"], HASH)
            self.assertNotEqual(row["paymentRef"], row["settlementTx"])
        check_figures(directory, ("settlement", "failure_cost"))

    def test_intervals_and_zero_predicted_positives(self):
        self.assertAlmostEqual(wilson(0, 10)[1], 0.27754, places=4)
        self.assertAlmostEqual(wilson(10, 10)[0], 0.72246, places=4)
        row = metrics([dict(label="adverse", blocked=False), dict(label="benign", blocked=False)])
        self.assertIsNone(row["precision"])
        self.assertIsNone(row["precision95"])
        self.assertEqual(row["f1"], 0)

    def test_duplicate_message_is_not_a_holdout(self):
        data = load(PUBLISHED / "controls.json")
        rows = data["text"]["rows"]
        rows[1] = rows[0]
        with self.assertRaisesRegex(ValueError, "repeated text"):
            controls(data)

    def test_shared_budget_is_separate_from_quote_checks(self):
        data = load(PUBLISHED / "controls.json")
        data["quotes"][0]["reason"] = "HOURLY_BUDGET_EXCEEDED"
        with self.assertRaisesRegex(ValueError, "quote decision"):
            controls(data)
        data = load(PUBLISHED / "controls.json")
        data["ledger"]["batches"][0][0]["reason"] = "INVALID_RESERVATION"
        with self.assertRaisesRegex(ValueError, "contention"):
            controls(data)

    def test_load_rejects_resubmitted_receipts_and_missing_payments(self):
        data = load(PUBLISHED / "load.json")
        first = data["rounds"][0]
        first["rows"][1]["tx"][0] = first["rows"][0]["tx"][0]
        with self.assertRaisesRegex(ValueError, "repeated receipt"):
            performance(data)
        first["rows"].pop()
        with self.assertRaisesRegex(ValueError, "incomplete load"):
            performance(data)

    def test_buyer_deltas_are_reconciled_per_lane(self):
        data = load(PUBLISHED / "load.json")
        debits = data["rounds"][1]["debits"]
        debits[0] -= data["price"]
        debits[1] += data["price"]
        with self.assertRaisesRegex(ValueError, "buyer/provider"):
            performance(data)

    def test_costs_distinguish_successful_payment_from_loss(self):
        data = load(PUBLISHED / "economics.json")
        cost = failure_cost(data)
        upfront = cost["upfront"]["curve"]
        self.assertEqual(upfront[0]["lossMicro"], 0)
        self.assertEqual(upfront[25]["lossMicro"], int(data["amount"]) / 4)
        self.assertEqual(cost["escrow"]["curve"][100]["lossMicro"], 0)
        valid = [r["result"] for r in data["rows"] if r["arm"] == "upfront" and r["scenario"] == "valid"]
        total = sum(r["settlementGas"] + r["validationGas"] + r["feedbackGas"] for r in valid)
        self.assertEqual(upfront[0]["gas"], total / len(valid))


if __name__ == "__main__":
    unittest.main()
