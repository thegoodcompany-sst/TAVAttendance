package com.example.tavattendance.core

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect

@Composable
fun TrackScreen(name: String) {
    LaunchedEffect(Unit) { Analytics.track(AnalyticsEventType.SCREEN_VIEW, name) }
}
