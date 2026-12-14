package cn.modelghost.codeghost.bridge;

import java.time.Duration;
import java.util.List;

public record BridgeConfig(List<String> command, Duration startup, Duration idle, Duration total,
    java.util.Map<String, String> environment) {
    public BridgeConfig(List<String> command, Duration startup, Duration idle, Duration total) {
        this(command, startup, idle, total, java.util.Map.of());
    }
    public BridgeConfig {
        command = List.copyOf(command);
        environment = java.util.Map.copyOf(environment);
        if (command.isEmpty() || startup.isNegative() || startup.isZero()
            || idle.isNegative() || idle.isZero() || total.isNegative() || total.isZero()) {
            throw new IllegalArgumentException("运行时或超时配置无效");
        }
    }
}
