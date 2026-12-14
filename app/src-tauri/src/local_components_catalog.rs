pub struct ComponentSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub kind: &'static str,
    pub commands: &'static [&'static str],
    pub args: &'static [&'static str],
    pub extensions: &'static [&'static str],
}

macro_rules! runtime {
    ($id:literal, $name:literal, [$($command:literal),+]) => {
        ComponentSpec { id: $id, name: $name, kind: "runtime", commands: &[$($command),+], args: &[], extensions: &[] }
    };
}

macro_rules! language_server {
    ($id:literal, $name:literal, $command:literal, [$($arg:literal),*], [$($extension:literal),+]) => {
        ComponentSpec { id: $id, name: $name, kind: "languageServer", commands: &[$command], args: &[$($arg),*], extensions: &[$($extension),+] }
    };
}

pub const COMPONENTS: &[ComponentSpec] = &[
    runtime!("node", "Node.js", ["node"]),
    runtime!("npm", "npm", ["npm"]),
    runtime!("pnpm", "pnpm", ["pnpm"]),
    runtime!("yarn", "Yarn", ["yarn"]),
    runtime!("bun", "Bun", ["bun"]),
    runtime!("python", "Python", ["python", "python3"]),
    runtime!("java", "Java", ["java"]),
    runtime!("javac", "Java 编译器", ["javac"]),
    runtime!("go", "Go", ["go"]),
    runtime!("cargo", "Cargo", ["cargo"]),
    runtime!("rustc", "Rust", ["rustc"]),
    runtime!("dotnet", ".NET（SDK 按项目另行验证）", ["dotnet"]),
    runtime!("git", "Git", ["git"]),
    runtime!("mvn", "Maven", ["mvn"]),
    runtime!("gradle", "Gradle", ["gradle"]),
    runtime!("pwsh", "PowerShell", ["pwsh", "powershell"]),
    runtime!("bash", "Bash", ["bash"]),
    language_server!("rust-analyzer", "Rust Analyzer", "rust-analyzer", [], [".rs"]),
    language_server!("typescript-language-server", "TypeScript / JavaScript", "typescript-language-server", ["--stdio"], [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]),
    language_server!("pyright-langserver", "Pyright", "pyright-langserver", ["--stdio"], [".py", ".pyi"]),
    language_server!("pylsp", "Python LSP", "pylsp", [], [".py", ".pyi"]),
    language_server!("gopls", "Go LSP", "gopls", [], [".go"]),
    language_server!("clangd", "Clangd", "clangd", [], [".c", ".h", ".cc", ".cpp", ".hpp", ".cxx"]),
    language_server!("lua-language-server", "Lua LSP", "lua-language-server", [], [".lua"]),
    language_server!("bash-language-server", "Bash LSP", "bash-language-server", ["start"], [".sh", ".bash"]),
    language_server!("vscode-json-language-server", "JSON LSP", "vscode-json-language-server", ["--stdio"], [".json", ".jsonc"]),
    language_server!("vscode-html-language-server", "HTML LSP", "vscode-html-language-server", ["--stdio"], [".html", ".htm"]),
    language_server!("vscode-css-language-server", "CSS LSP", "vscode-css-language-server", ["--stdio"], [".css", ".scss", ".less"]),
    language_server!("jdtls", "Java LSP", "jdtls", [], [".java"]),
];
