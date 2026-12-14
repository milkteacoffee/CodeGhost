package cn.modelghost.codeghost;

import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;

/** 只读取系统公开安装位置和已重定向的桌面/下载目录，不读取产品配置。 */
public final class ProgramLocations {
    public record Locations(List<String> programs, List<String> directories) { }
    private static final String SCRIPT = """
        $ErrorActionPreference='Stop'
        [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
        $programs=[Collections.Generic.List[string]]::new()
        $directories=[Collections.Generic.List[string]]::new()
        foreach($hive in @([Microsoft.Win32.RegistryHive]::CurrentUser,[Microsoft.Win32.RegistryHive]::LocalMachine)) {
          foreach($view in @([Microsoft.Win32.RegistryView]::Registry64,[Microsoft.Win32.RegistryView]::Registry32)) {
            $root=[Microsoft.Win32.RegistryKey]::OpenBaseKey($hive,$view)
            try {
              $key=$root.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\CodeGhost')
              if($key) { try { $value=$key.GetValue('InstallLocation');if($value -is [string] -and $value){$programs.Add([IO.Path]::Combine($value,'CodeGhost.exe'))} } finally {$key.Close()} }
              $key=$root.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\CodeGhost.exe')
              if($key) { try { $value=$key.GetValue('');if($value -is [string] -and $value){$programs.Add($value)} } finally {$key.Close()} }
            } finally {$root.Close()}
          }
        }
        $key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders')
        if($key) { try { foreach($name in @('Desktop','{374DE290-123F-4565-9164-39C4925E467B}')) {$value=$key.GetValue($name);if($value -is [string] -and $value){$directories.Add($value)}} } finally {$key.Close()} }
        @{programs=@($programs | Select-Object -Unique);directories=@($directories | Select-Object -Unique)} | ConvertTo-Json -Compress
        """;
    private ProgramLocations() { }

    public static Locations read() throws InterruptedException {
        if (!System.getProperty("os.name").toLowerCase(java.util.Locale.ROOT).contains("win")) { return new Locations(List.of(), List.of()); }
        try {
            String encoded = Base64.getEncoder().encodeToString(SCRIPT.getBytes(StandardCharsets.UTF_16LE));
            return parse(RuntimeLocator.run(List.of("powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded), Duration.ofSeconds(5)));
        } catch (IOException | RuntimeException error) { return new Locations(List.of(), List.of()); }
    }

    public static Locations parse(String output) {
        if (output.length() > 16384) { throw new IllegalArgumentException("公开位置记录过大"); }
        var value = JsonParser.parseString(output).getAsJsonObject();
        List<List<String>> result = new ArrayList<>();
        for (String name : List.of("programs", "directories")) {
            List<String> paths = new ArrayList<>();
            var entries = value.getAsJsonArray(name);
            if (entries == null || entries.size() > 32) { throw new IllegalArgumentException("公开位置格式无效"); }
            for (var entry : entries) {
                if (!entry.isJsonPrimitive() || !entry.getAsJsonPrimitive().isString()) { throw new IllegalArgumentException("公开位置必须是文本"); }
                String path = entry.getAsString();
                if (path.isBlank() || path.length() > 4096 || path.chars().anyMatch(Character::isISOControl)) { throw new IllegalArgumentException("公开位置无效"); }
                paths.add(path);
            }
            result.add(List.copyOf(paths));
        }
        return new Locations(result.get(0), result.get(1));
    }
}
