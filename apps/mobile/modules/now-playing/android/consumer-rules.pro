# PredictiveBackModule turns ReactActivity's always-enabled back callback off at the app's root
# (so Android shows its back-to-home preview), reaching it by name.
-keepclassmembers class com.facebook.react.ReactActivity {
  androidx.activity.OnBackPressedCallback mBackPressedCallback;
}
