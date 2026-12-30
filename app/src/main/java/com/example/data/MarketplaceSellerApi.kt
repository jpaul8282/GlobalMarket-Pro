package com.example.data

import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Calls the authenticated marketplace seller-onboarding API.
 * Pass an HTTPS API base URL from the app's environment configuration.
 * This class never contains Stripe or Firebase Admin credentials.
 */
class MarketplaceSellerApi(
    private val apiBaseUrl: String,
    private val auth: FirebaseAuth = FirebaseAuth.getInstance(),
    private val client: OkHttpClient = OkHttpClient.Builder()
        .callTimeout(30, TimeUnit.SECONDS)
        .build()
) {
    data class OnboardingResult(
        val sellerId: String,
        val onboardingUrl: String,
        val payoutSchedule: String
    )

    suspend fun startOnboarding(country: String): OnboardingResult {
        require(apiBaseUrl.startsWith("https://")) { "Marketplace API must use HTTPS" }
        require(country.matches(Regex("^[A-Z]{2}$"))) { "Country must be an uppercase ISO alpha-2 code" }

        val user = auth.currentUser ?: throw IllegalStateException("Sign in before starting seller onboarding")
        val token = user.getIdToken(false).awaitToken()
            ?: throw IllegalStateException("Firebase did not return an ID token")

        val body = JSONObject().put("country", country)
            .toString().toRequestBody("application/json; charset=utf-8".toMediaType())
        val request = Request.Builder()
            .url("${apiBaseUrl.trimEnd('/')}/api/sellers/onboard")
            .header("Authorization", "Bearer $token")
            .post(body)
            .build()

        return withContext(Dispatchers.IO) {
            client.newCall(request).execute().use { response ->
                val payload = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    throw IOException("Seller onboarding request failed (HTTP ${response.code})")
                }
                val json = JSONObject(payload)
                val url = json.getString("onboardingUrl")
                require(url.startsWith("https://")) { "Stripe returned a non-HTTPS onboarding URL" }
                OnboardingResult(
                    sellerId = json.getString("sellerId"),
                    onboardingUrl = url,
                    payoutSchedule = json.optString("payoutSchedule", "daily")
                )
            }
        }
    }

    private suspend fun com.google.android.gms.tasks.Task<com.google.firebase.auth.GetTokenResult>.awaitToken(): String? =
        suspendCancellableCoroutine { continuation ->
            addOnSuccessListener { result ->
                if (continuation.isActive) continuation.resume(result.token)
            }.addOnFailureListener { error ->
                if (continuation.isActive) continuation.resumeWithException(error)
            }
        }
}
