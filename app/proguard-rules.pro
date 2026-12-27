# Binaire IPTV — règles R8 (versions site et Play Store).

# Les énumérations sont enregistrées par leur nom (ex. « MOVIE:123 » dans Ma liste) : garder les noms.
-keepclassmembers,allowoptimization enum * {
    public static **[] values();
    public static ** valueOf(java.lang.String);
}
-keepnames enum com.binaire.iptv.** { *; }

# Décodeurs FFmpeg (nextlib) : chargés par JNI / réflexion.
-keep class io.github.anilbeesetti.nextlib.** { *; }
-keep class androidx.media3.decoder.** { *; }
-keepclasseswithmembernames class * { native <methods>; }

# Tâche de notification des nouveaux épisodes : WorkManager la retrouve par son nom de classe.
-keep class com.binaire.iptv.SeriesNotifier$Worker { <init>(...); }

# Rapports de plantage lisibles (numéros de ligne).
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
