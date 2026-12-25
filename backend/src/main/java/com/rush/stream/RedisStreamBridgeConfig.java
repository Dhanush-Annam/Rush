package com.rush.stream;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.listener.ChannelTopic;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;

import java.nio.charset.StandardCharsets;

/**
 * Wires Redis Pub/Sub listener container so all backend replicas receive real-time SSE events.
 */
@Configuration
public class RedisStreamBridgeConfig {

    @Bean
    public RedisMessageListenerContainer rushRedisListenerContainer(
            RedisConnectionFactory connectionFactory,
            EventStreamHub eventStreamHub
    ) {
        RedisMessageListenerContainer container = new RedisMessageListenerContainer();
        container.setConnectionFactory(connectionFactory);
        container.addMessageListener(
                (message, pattern) -> eventStreamHub.onRedisMessage(new String(message.getBody(), StandardCharsets.UTF_8)),
                new ChannelTopic(EventStreamHub.REDIS_CHANNEL)
        );
        return container;
    }
}
