package com.example.tavattendance.data.service

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Feature flags backed by the `feature_flags` Postgres table (migration 012).
 * Flags ship OFF; an admin flips them when a feature is ready. Mirrors the iOS
 * FeatureFlagStore. Stage [load] alongside the profile and [replace] only
 * once the account is verified.
 */
object FeatureFlags {
    const val PARENT_PORTAL = "parent_portal"
    const val PUSH_NOTIFICATIONS = "push_notifications"
    const val STUDENT_PHOTOS = "student_photos"
    const val STUDY_SPACE_TRACKING = "study_space_tracking"
    const val TEST_MODE = "test_mode"
    const val SESSION_NOTES = "session_notes"
    const val QR_SIGN_IN = "qr_sign_in"
    const val ANALYTICS = "analytics"
    const val RETROSPECTIVE_SESSIONS = "retrospective_sessions"

    private val _flags = MutableStateFlow<Map<String, Boolean>>(emptyMap())
    val flags: StateFlow<Map<String, Boolean>> = _flags.asStateFlow()

    internal suspend fun load(
        timeoutMillis: Long = 5_000,
        fetch: suspend () -> Map<String, Boolean> = AttendanceService::fetchFeatureFlags,
    ): Map<String, Boolean> {
        val values = try {
            // A slow flag service must not indefinitely delay access to attendance.
            withTimeoutOrNull(timeoutMillis) { fetch() } ?: emptyMap()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            emptyMap()
        }
        // The data source may translate even a cancelled request into an empty map.
        currentCoroutineContext().ensureActive()
        return values
    }

    internal fun replace(snapshot: Map<String, Boolean>) {
        _flags.value = snapshot
    }

    internal fun clear() {
        _flags.value = emptyMap()
    }

    fun isEnabled(key: String): Boolean = _flags.value[key] == true
}
