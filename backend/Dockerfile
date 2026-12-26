# syntax=docker/dockerfile:1
FROM eclipse-temurin:21-jdk-alpine AS build
WORKDIR /app

COPY .mvn .mvn
COPY mvnw pom.xml ./
COPY src/main src/main

# Normalize line endings defensively in case a Windows checkout introduced CRLF.
# Use a single Maven build layer with BuildKit cache mounts instead of
# dependency:go-offline (which downloads unused test/plugin artifacts and often
# still re-resolves dependencies during package). Bounded resolver timeouts prevent
# hung CI/local builds.
RUN sed -i 's/\r$//' mvnw && chmod +x mvnw
RUN --mount=type=cache,id=rush-maven-cache,target=/root/.m2 \
    MAVEN_OPTS="-Daether.connector.connectTimeout=15000 -Daether.connector.requestTimeout=60000 -Daether.connector.http.retryHandler.count=3" \
    ./mvnw -B -ntp -Dmaven.test.skip=true package

FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
RUN addgroup -S rush && adduser -S rush -G rush
COPY --from=build /app/target/*.jar app.jar
USER rush

EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=25s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/actuator/health/liveness | grep -q '"UP"' || exit 1
ENTRYPOINT ["java", "-XX:+UseContainerSupport", "-XX:MaxRAMPercentage=75.0", "-jar", "app.jar"]
