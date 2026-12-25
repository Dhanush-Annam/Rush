package com.rush.ops;

import com.rush.ops.PlatformStatsService.PlatformOverview;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Public read-only platform overview endpoint exposing live PostgreSQL aggregates
 * and non-sensitive runtime capability flags (no user/payment/PII data).
 */
@RestController
@RequestMapping("/api/stats")
public class PlatformStatsController {

    private final PlatformStatsService platformStatsService;

    public PlatformStatsController(PlatformStatsService platformStatsService) {
        this.platformStatsService = platformStatsService;
    }

    @GetMapping("/overview")
    public PlatformOverview overview() {
        return platformStatsService.overview();
    }
}
