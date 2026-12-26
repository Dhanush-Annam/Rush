package com.rush.unit;

import com.rush.common.ClientIpResolver;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class ClientIpResolverUnitTest {

    @Test
    void ignoresSpoofedForwardedHeadersFromUntrustedPeer() {
        ClientIpResolver resolver = new ClientIpResolver(List.of());
        MockHttpServletRequest req = new MockHttpServletRequest();
        req.setRemoteAddr("203.0.113.10");
        req.addHeader("X-Forwarded-For", "1.2.3.4, 5.6.7.8");
        req.addHeader("X-Real-IP", "9.9.9.9");

        assertThat(resolver.resolve(req)).isEqualTo("203.0.113.10");
    }

    @Test
    void walksForwardedChainRightToLeftAcrossTrustedProxiesAndRejectsLeftmostSpoof() {
        ClientIpResolver resolver = new ClientIpResolver(List.of("172.16.0.0/12", "10.0.0.0/8", "127.0.0.1/32"));

        MockHttpServletRequest req = new MockHttpServletRequest();
        req.setRemoteAddr("172.18.0.5");
        req.addHeader("X-Forwarded-For", "1.1.1.1, 198.51.100.42, 10.0.0.2");

        // Must pick 198.51.100.42 (rightmost untrusted hop), NOT attacker-injected 1.1.1.1
        assertThat(resolver.resolve(req)).isEqualTo("198.51.100.42");
    }

    @Test
    void ignoresInvalidHeaderTokensAndFallsBackSafely() {
        ClientIpResolver resolver = new ClientIpResolver(List.of("172.16.0.0/12"));

        MockHttpServletRequest req = new MockHttpServletRequest();
        req.setRemoteAddr("172.18.0.4");
        req.addHeader("X-Forwarded-For", "evil.host.local, not-an-ip, 172.18.0.9");

        assertThat(resolver.resolve(req)).isEqualTo("172.18.0.4");
    }
}
