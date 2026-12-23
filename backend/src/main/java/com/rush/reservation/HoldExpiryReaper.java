package com.rush.reservation;

import com.rush.config.RushProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
public class HoldExpiryReaper {

    private static final Logger log = LoggerFactory.getLogger(HoldExpiryReaper.class);

    private final ReservationService reservationService;
    private final RushProperties properties;

    public HoldExpiryReaper(ReservationService reservationService, RushProperties properties) {
        this.reservationService = reservationService;
        this.properties = properties;
    }

    @Scheduled(fixedDelayString = "${rush.reaper.fixed-delay-ms:2000}")
    public void reapScheduled() {
        if (!properties.reaper().enabled()) {
            return;
        }
        int reaped = reservationService.reapExpiredHolds(properties.reaper().batchSize());
        if (reaped > 0) {
            log.info("Reaped {} expired seat holds", reaped);
        }
    }
}
