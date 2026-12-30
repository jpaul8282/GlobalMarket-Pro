package com.example.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import com.example.data.MarketplaceSellerApi
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.launch

@Composable
fun SellerOnboardingCard(apiBaseUrl: String) {
    val uriHandler = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    var country by remember { mutableStateOf("NL") }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("Complete Stripe's secure identity and bank details to activate seller payouts.") }
    val configured = apiBaseUrl.startsWith("https://")

    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
    ) {
        Column(
            modifier = Modifier.padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text("Stripe seller onboarding", style = MaterialTheme.typography.titleMedium)
            Text(
                "Connect your seller account through Stripe-hosted verification. No payout is initiated by this step.",
                style = MaterialTheme.typography.bodySmall
            )
            OutlinedTextField(
                value = country,
                onValueChange = { country = it.uppercase().take(2) },
                label = { Text("Seller country (ISO code)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Text(message, style = MaterialTheme.typography.bodySmall)
            Button(
                enabled = configured && !busy && country.matches(Regex("^[A-Z]{2}$")),
                onClick = {
                    scope.launch {
                        busy = true
                        message = "Preparing secure Stripe onboarding…"
                        try {
                            val result = MarketplaceSellerApi(
                                apiBaseUrl = apiBaseUrl,
                                auth = FirebaseAuth.getInstance()
                            ).startOnboarding(country)
                            uriHandler.openUri(result.onboardingUrl)
                            message = "Stripe onboarding opened. Payout schedule: ${result.payoutSchedule}. Verification and Stripe eligibility are still required."
                        } catch (error: Exception) {
                            message = error.message ?: "Unable to start seller onboarding."
                        } finally {
                            busy = false
                        }
                    }
                },
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors()
            ) {
                if (busy) CircularProgressIndicator() else Text(if (configured) "Continue with Stripe" else "API URL not configured")
            }
        }
    }
}
