package com.rush.config;

import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import java.time.Clock;

@Configuration
@EnableScheduling
@EnableConfigurationProperties(RushProperties.class)
public class RushConfig implements WebMvcConfigurer {

    private final RushProperties properties;

    public RushConfig(RushProperties properties) {
        this.properties = properties;
    }

    @Bean
    public Clock clock() {
        return Clock.systemUTC();
    }

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        String[] origins = properties.cors().allowedOriginPatterns().toArray(String[]::new);
        registry.addMapping("/api/**")
                .allowedOriginPatterns(origins)
                .allowedMethods("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS")
                .allowedHeaders("Authorization", "Content-Type", "Idempotency-Key", "X-Admission-Token", "X-Request-Id", "X-Rush-Signature", "X-CSRF-Token")
                .exposedHeaders("X-Request-Id", "X-RateLimit-Remaining")
                .allowCredentials(true)
                .maxAge(3600);
    }
}
