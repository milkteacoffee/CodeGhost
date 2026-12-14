plugins {
    java
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "cn.modelghost"
version = "0.0.0.7"

repositories {
    mavenCentral()
    intellijPlatform {
        defaultRepositories()
    }
}

dependencies {
    intellijPlatform {
        local(providers.gradleProperty("ideaHome").get())
        bundledPlugin("com.intellij.modules.jcef")
        instrumentationTools()
    }
}

java {
    sourceCompatibility = JavaVersion.VERSION_21
    targetCompatibility = JavaVersion.VERSION_21
}

tasks.withType<JavaCompile>().configureEach {
    options.encoding = "UTF-8"
    options.release.set(21)
}

intellijPlatform {
    pluginConfiguration {
        ideaVersion {
            sinceBuild = "262"
            untilBuild = "262.*"
        }
    }
}

val bridgeTest by tasks.registering(JavaExec::class) {
    dependsOn(tasks.testClasses)
    classpath = sourceSets.test.get().runtimeClasspath
    mainClass.set("cn.modelghost.codeghost.BridgeRegression")
    systemProperty("java.awt.headless", "true")
}

tasks.check {
    dependsOn(bridgeTest)
}

val uiTest by tasks.registering(JavaExec::class) {
    dependsOn(tasks.testClasses)
    classpath = sourceSets.test.get().runtimeClasspath
    mainClass.set("cn.modelghost.codeghost.UiRegression")
    systemProperty("java.awt.headless", "true")
}

tasks.check {
    dependsOn(uiTest)
}

val webviewOutput = layout.buildDirectory.dir("generated/webview")
val buildWebview by tasks.registering(Exec::class) {
    inputs.dir("../../app/src")
    inputs.file("../../app/package-lock.json")
    outputs.dir(webviewOutput)
    commandLine("node", "scripts/build-webview.mjs", "--out", webviewOutput.get().asFile.absolutePath)
}

tasks.processResources {
    dependsOn(buildWebview)
    from(webviewOutput) { into("web") }
}
