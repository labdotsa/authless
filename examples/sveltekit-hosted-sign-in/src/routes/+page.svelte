<script lang="ts">
import { page } from "$app/state";

const result = $derived(page.url.searchParams.get("result"));
const recoveryMessage = $derived(
  result === "authorization_denied"
    ? "Sign-in was cancelled. You can try again when you are ready."
    : result === "authorization_transaction_invalid" ||
        result === "authorization_state_invalid"
      ? "This sign-in attempt has expired or already been used. Please start again."
      : null,
);
</script>

<svelte:head><title>Sign in · Authless example</title></svelte:head>
<main class="auth-frame" aria-labelledby="sign-in-heading">
  <header class="auth-brand">Authless</header>
  <h1 id="sign-in-heading">Sign in</h1>
  <p>Continue securely with your Authless account.</p>
  {#if recoveryMessage}<p role="alert">{recoveryMessage}</p>{/if}
  <form method="POST" action="/sign-in"><button type="submit">Sign in with Authless</button></form>
  <p class="auth-note">Hosted sign-in example. Authentication starts only when you choose to sign in.</p>
</main>
