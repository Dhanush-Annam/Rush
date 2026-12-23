package com.rush;

import org.springframework.boot.SpringApplication;

public class TestRushBackendApplication {

	public static void main(String[] args) {
		SpringApplication.from(RushBackendApplication::main).with(TestcontainersConfiguration.class).run(args);
	}

}
