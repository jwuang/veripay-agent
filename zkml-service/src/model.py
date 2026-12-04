"""Synthetic wallet snapshots, in the wire order used by the risk classifier."""

import numpy as np
from torch import nn


SEED = 42
FEATURES = (
    "wallet_age_5y", "collateral_ratio_3x", "liquidations_10", "borrow_utilization",
    "collateral_volatility", "largest_position_share", "stablecoin_share", "repayment_rate",
    "debt_growth", "liquid_reserve_share", "protocol_diversity_10", "activity_90d",
)


def wallet_dataset(size=8192, seed=SEED):
    rng = np.random.default_rng(seed)
    age = rng.beta(1.6, 2, size)
    utilization = rng.beta(2, 2, size)
    collateral = np.clip(0.93 - 0.55 * utilization + rng.normal(0, 0.15, size), 0, 1)
    volatility = rng.beta(2, 3, size)
    concentration = rng.beta(2, 2, size)
    stable = rng.beta(2, 4, size)
    repaid = rng.beta(5, 1.5, size)
    growth = rng.beta(1.5, 3, size)
    reserves = rng.beta(2, 4, size)
    diversity = np.minimum(rng.poisson(1 + 4 * age), 10) / 10
    activity = rng.binomial(90, 0.15 + 0.65 * age) / 90
    liquidations = np.minimum(rng.poisson(0.1 + 3 * utilization * (1 - repaid)), 10) / 10
    features = np.column_stack((age, collateral, liquidations, utilization, volatility, concentration,
                                stable, repaid, growth, reserves, diversity, activity)).astype(np.float32)
    # Leverage becomes more costly when volatile collateral is concentrated and reserves are thin.
    stress = (4 * (0.55 - collateral) + 3 * (utilization - 0.5) + 3 * liquidations
              + 4 * volatility * concentration * utilization + 2 * growth * (1 - reserves)
              - 2 * (repaid - 0.65) - stable - reserves - 0.5 * age - 0.4 * diversity - 0.2 * activity)
    labels = (stress + rng.logistic(0, 0.42, size) > 0).astype(np.int64)
    return features, labels


class RiskMLP(nn.Sequential):
    def __init__(self, hidden=(32, 16)):
        first, second = hidden
        super().__init__(nn.Linear(len(FEATURES), first), nn.ReLU(),
                         nn.Linear(first, second), nn.ReLU(), nn.Linear(second, 2))
