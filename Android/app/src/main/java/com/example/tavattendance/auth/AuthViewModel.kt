package com.example.tavattendance.auth

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.tavattendance.core.Analytics
import com.example.tavattendance.core.SafeLog
import com.example.tavattendance.core.SupabaseClient
import com.example.tavattendance.data.models.Profile
import com.example.tavattendance.data.service.FeatureFlags
import com.example.tavattendance.data.store.PendingAttendanceStore
import com.example.tavattendance.push.PushTokenRegistrar
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.providers.builtin.Email
import io.github.jan.supabase.auth.status.SessionStatus
import io.github.jan.supabase.postgrest.from
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class AuthViewModel(application: Application) : AndroidViewModel(application) {
    private val supabase = SupabaseClient.client
    private val pendingAttendanceStore = PendingAttendanceStore(application)

    private val _isLoading = MutableStateFlow(true)
    val isLoading = _isLoading.asStateFlow()

    private val _isAuthenticated = MutableStateFlow(false)
    val isAuthenticated = _isAuthenticated.asStateFlow()

    private val _authError = MutableStateFlow<String?>(null)
    val authError = _authError.asStateFlow()
    private val _signingIn = MutableStateFlow(false)
    val signingIn = _signingIn.asStateFlow()
    private var signingOut = false

    private val account = AccountSession(
        scope = viewModelScope,
        currentUserId = { supabase.auth.currentUserOrNull()?.id },
        fetchProfile = { userId ->
            supabase.from("profiles").select {
                filter { eq("id", userId) }
            }.decodeSingle<Profile>()
        },
        loadFlags = { FeatureFlags.load() },
        onProfileError = { SafeLog.error("AuthVM", "fetchProfile failed", it) },
        onProfileReady = {
            if (FeatureFlags.isEnabled(FeatureFlags.ANALYTICS)) {
                try {
                    Analytics.start(getApplication<Application>())
                } catch (e: Exception) {
                    SafeLog.warning("AuthVM", "Analytics startup failed", e)
                }
            }
            PushTokenRegistrar.registerIfEnabled()
        }
    )
    val currentProfile = account.currentProfile
    val profileError = account.profileError

    init {
        viewModelScope.launch {
            supabase.auth.sessionStatus.collect { status ->
                if (signingOut) return@collect
                when (status) {
                    is SessionStatus.Authenticated -> setAccount(status.session.user?.id)
                    is SessionStatus.NotAuthenticated -> setAccount(null)
                    is SessionStatus.Initializing -> {
                        _isLoading.value = true
                        _isAuthenticated.value = false
                        // The saved offline queue still needs its owner to be resolved.
                        account.activate(null)
                    }
                    is SessionStatus.RefreshFailure -> {
                        account.refreshFailed()
                        _isLoading.value = false
                    }
                }
            }
        }
    }

    private fun setAccount(userId: String?) {
        if (userId != null) pendingAttendanceStore.activateOwner(userId)
        else pendingAttendanceStore.clear()
        account.activate(userId)
        _isAuthenticated.value = userId != null
        _isLoading.value = signingOut
    }

    fun retryFetchProfile() = account.retry()

    fun signIn(email: String, password: String) {
        if (signingOut || isAuthenticated.value || isLoading.value || !_signingIn.compareAndSet(false, true)) return
        viewModelScope.launch {
            _authError.value = null
            try {
                supabase.auth.signInWith(Email) {
                    this.email = email.trim()
                    this.password = password
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _authError.value = signInError(e)
            } finally {
                _signingIn.value = false
            }
        }
    }

    fun signOut() {
        if (signingOut) return
        // Clear synchronously before the auth request so no stale queue survives an
        // offline/failed sign-out or becomes visible to a subsequent account.
        val userId = currentProfile.value?.id ?: supabase.auth.currentUserOrNull()?.id
        signingOut = true
        setAccount(null)
        viewModelScope.launch {
            try {
                signOutSession(
                    userId,
                    currentUserId = { supabase.auth.currentUserOrNull()?.id },
                    revoke = { supabase.auth.signOut() },
                    clearLocal = { supabase.auth.clearSession() }
                )
                BiometricPrefs.afterSignOut(
                    getApplication(),
                    sessionCleared = supabase.auth.sessionStatus.value is SessionStatus.NotAuthenticated &&
                        supabase.auth.currentUserOrNull() == null,
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                SafeLog.warning("AuthVM", "Local sign-out failed", e)
                _authError.value = "Could not clear the saved session. Keep this device secure."
            } finally {
                signingOut = false
                _isLoading.value = false
                val latest = supabase.auth.sessionStatus.value as? SessionStatus.Authenticated
                latest?.session?.user?.id?.takeIf { it != userId }?.let(::setAccount)
            }
        }
    }
}

internal fun signInError(error: Exception): String {
    val message = error.message.orEmpty().lowercase()
    return when {
        "invalid_credentials" in message || "invalid login" in message -> "Invalid email or password"
        "network" in message || "connect" in message -> "Network error. Check your connection."
        "email_not_confirmed" in message -> "Confirm your email address before signing in."
        else -> "Sign in failed. Please try again."
    }
}

internal suspend fun signOutSession(
    userId: String?,
    currentUserId: () -> String?,
    revoke: suspend () -> Unit,
    clearLocal: suspend () -> Unit,
) {
    val active = currentUserId()
    if (active != null && active != userId) return
    try {
        revoke()
    } catch (_: Exception) {
        currentCoroutineContext().ensureActive()
        // A transport failure can leave the SDK session on disk. During a failed
        // token refresh the SDK may also have no readable current user.
        val current = currentUserId()
        if (current == null || current == userId) clearLocal()
    }
}

// Session changes and retries run on the view model's main dispatcher. Never block
// the auth collector waiting for a network request from a previous session.
internal class AccountSession(
    private val scope: CoroutineScope,
    private val currentUserId: () -> String?,
    private val fetchProfile: suspend (String) -> Profile,
    private val loadFlags: suspend () -> Map<String, Boolean>,
    private val onProfileError: (Exception) -> Unit,
    private val onProfileReady: suspend () -> Unit,
) {
    private var owner: String? = null
    private var request: Job? = null
    private val _currentProfile = MutableStateFlow<Profile?>(null)
    val currentProfile = _currentProfile.asStateFlow()
    private val _profileError = MutableStateFlow<String?>(null)
    val profileError = _profileError.asStateFlow()

    fun activate(userId: String?) {
        request?.cancel()
        if (userId == null || owner != userId) clearProfile()
        owner = userId
        if (userId != null) load(userId)
    }

    private fun clearFeatures() {
        Analytics.setAccount(null)
        FeatureFlags.clear()
    }

    private fun clearProfile() {
        clearFeatures()
        _currentProfile.value = null
        _profileError.value = null
    }

    fun refreshFailed() {
        request?.cancel()
        clearFeatures()
        if (owner != null && _currentProfile.value == null) {
            _profileError.value = "Failed to load profile"
        }
    }

    fun retry() {
        owner?.takeIf { it == currentUserId() }?.let(::activate)
    }

    private suspend fun isCurrent(userId: String): Boolean {
        currentCoroutineContext().ensureActive()
        return owner == userId && currentUserId() == userId
    }

    private fun load(userId: String) {
        _profileError.value = null
        request = scope.launch {
            if (!isCurrent(userId)) return@launch
            val flags = async { loadFlags() }
            val profile = try {
                fetchProfile(userId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                flags.cancel()
                if (!isCurrent(userId)) return@launch
                clearFeatures()
                onProfileError(e)
                _profileError.value = "Failed to load profile"
                return@launch
            }
            if (!isCurrent(userId)) {
                flags.cancel()
                return@launch
            }
            if (profile.id != userId || profile.role !in setOf("admin", "tutor", "parent", "arrival_station")) {
                flags.cancel()
                clearProfile()
                onProfileError(IllegalStateException("Invalid account profile"))
                _profileError.value = "Failed to load profile"
                return@launch
            }
            // Keep a same-role refresh visible, but drop a revoked role immediately.
            val previous = _currentProfile.value
            if (previous != null && previous.role != profile.role) clearProfile()
            val snapshot = flags.await()
            if (!isCurrent(userId)) return@launch
            Analytics.setAccount(profile.takeIf { snapshot[FeatureFlags.ANALYTICS] == true })
            FeatureFlags.replace(snapshot)
            _currentProfile.value = profile
            onProfileReady()
        }
    }
}
