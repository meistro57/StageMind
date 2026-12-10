plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.meistro.stagemind.remote"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.meistro.stagemind.remote"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Release signing is deliberately not configured here: the keystore
            // stays on Mark's machine, never in the repo.
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

// No dependencies on purpose: platform WebView + framework widgets only.
// Fewer moving parts on show night.
