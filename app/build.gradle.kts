plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Fournis par GitHub Actions ; valeurs par défaut pour une compilation locale.
val appVersion: String = System.getenv("APP_VERSION")?.removePrefix("v") ?: "1.0.0"
val appVersionCode: Int = System.getenv("GITHUB_RUN_NUMBER")?.toIntOrNull() ?: 1
val updateRepo: String = System.getenv("GITHUB_REPOSITORY") ?: ""
val keystoreFile: String? = System.getenv("KEYSTORE_FILE")

android {
    namespace = "com.binaire.iptv"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.binaire.iptv"
        minSdk = 21
        targetSdk = 36  // exigé par Google Play depuis le 31/08/2026
        versionCode = appVersionCode
        versionName = appVersion
        buildConfigField("String", "UPDATE_REPO", "\"$updateRepo\"")
    }

    // Langues de l'appli : on ne garde que celles-ci dans les bibliothèques (AppCompat,
    // media3… en apportent plus de 80, inutiles et visibles nulle part).
    androidResources {
        localeFilters += listOf("fr", "en", "de", "es", "it")
    }

    buildFeatures {
        buildConfig = true
    }

    // Deux versions de la même appli :
    // - direct : distribuée par le site / Downloader, avec sa mise à jour intégrée ;
    // - play   : Google Play (qui gère lui-même les mises à jour) — sans mise à jour
    //            intégrée ni permission d'installer des APK, interdites sur le Play Store.
    flavorDimensions += "dist"
    productFlavors {
        create("direct") {
            dimension = "dist"
            // Décodeur FFmpeg : uniquement pour les processeurs ARM (téléphones, box, TV, Fire TV).
            // Les bibliothèques x86 (émulateurs, rares PC sous Android) pesaient 5 Mo de plus.
            // Le Play Store découpe déjà le fichier par processeur : rien à faire côté play.
            ndk { abiFilters += listOf("armeabi-v7a", "arm64-v8a") }
        }
        create("play") {
            dimension = "dist"
            buildConfigField("String", "UPDATE_REPO", "\"\"")
            // La protection automatique du Play Store exige Android 7.0 (API 24) minimum.
            // Les vieilles box Android 5/6 gardent la version du site (flavor direct, minSdk 21).
            minSdk = 24
        }
    }

    signingConfigs {
        create("release") {
            if (keystoreFile != null) {
                storeFile = file(keystoreFile)
                storePassword = System.getenv("KEYSTORE_PASSWORD")
                keyAlias = System.getenv("KEY_ALIAS")
                keyPassword = System.getenv("KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            // Optimisation R8 (code compressé, optimisé, obscurci) et retrait des ressources
            // inutilisées, pour les deux versions : validée sur le Play Store, elle divise par deux
            // le code de la version du site. -Pbinaire.minify (ancienne option de la CI) n'est plus utile.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Clé fixe (obligatoire pour les mises à jour) quand elle est fournie, sinon clé de debug.
            signingConfig = if (keystoreFile != null) signingConfigs.getByName("release")
            else signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    val media3 = "1.7.1"
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    implementation("androidx.media3:media3-exoplayer:$media3")
    implementation("androidx.media3:media3-exoplayer-hls:$media3")
    implementation("androidx.media3:media3-ui:$media3")
    implementation("androidx.media3:media3-datasource-okhttp:$media3")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // Abonnement Premium via Google Play : version Play Store uniquement.
    "playImplementation"("com.android.billingclient:billing:8.3.0")
    "playImplementation"("com.google.android.play:app-update-ktx:2.1.0")
    implementation("io.coil-kt:coil:2.7.0")
    implementation("com.google.zxing:core:3.5.3")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    // Décodeur FFmpeg pour media3 (AC3/DTS/E-AC3…) : son des films que certains
    // téléphones ne décodent pas en matériel. Versionné <media3>-<nextlib>.
    implementation("io.github.anilbeesetti:nextlib-media3ext:1.7.1-0.9.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20231013")
}
