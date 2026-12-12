<script lang="ts">
let { data } = $props();
</script>

<svelte:head><title>Your account · Authless example</title></svelte:head>
<main class="auth-frame" aria-labelledby="account-heading">
  <header class="auth-brand">Authless</header>
  <h1 id="account-heading">Your account</h1>
  {#if data.status === "signed_in"}
    <p role="status">You are signed in.</p>
    <form method="POST" action="/logout"><button type="submit">Sign out</button></form>
  {:else}
    <p role="status">You are signed out. Sign in to continue.</p>
    <form method="POST" action="/sign-in"><button type="submit">Sign in with Authless</button></form>
  {/if}
</main>
