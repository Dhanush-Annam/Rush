package com.rush.reservation;

public enum HoldStrategy {
    POSTGRES_CONDITIONAL,
    POSTGRES_PESSIMISTIC,
    REDIS_GATE_POSTGRES
}
