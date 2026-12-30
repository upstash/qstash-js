<script lang="ts">
	// Hardcoded URL and payload
	const url = '/api';
	const payload = { key: 'value' };

	let result = $state('');
	let loading = $state(false);

	async function sendRequest() {
		loading = true;
		try {
			const response = await fetch(url, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});
			result = `${response.status} ${await response.text()}`;
		} catch (error) {
			result = `Error: ${error instanceof Error ? error.message : error}`;
		} finally {
			loading = false;
		}
	}
</script>

<svelte:head>
	<title>QStash with SvelteKit</title>
</svelte:head>

<main>
	<h1>QStash with SvelteKit</h1>
	<p class="muted">
		The endpoint at <code>/api</code> only accepts requests signed by QStash. Send one without a signature
		to see it being denied.
	</p>

	<button onclick={sendRequest} disabled={loading}>
		{loading ? 'Sending...' : 'Send request'}
	</button>

	{#if result}
		<h2>Response</h2>
		<pre role="status">{result}</pre>
	{/if}
</main>

<style>
	:global(:root) {
		color-scheme: light dark;
	}

	:global(body) {
		margin: 0;
		background: light-dark(#fafafa, #111113);
		color: light-dark(#18181b, #f4f4f5);
		font:
			16px/1.5 system-ui,
			sans-serif;
	}

	main {
		max-width: 640px;
		margin: 0 auto;
		padding: 48px 16px;
	}

	h1 {
		margin: 0;
		font-size: 24px;
	}

	h2 {
		margin: 32px 0 8px;
		font-size: 16px;
	}

	.muted {
		margin: 8px 0 32px;
		color: light-dark(#52525b, #a1a1aa);
	}

	button {
		padding: 8px 12px;
		border: 0;
		border-radius: 6px;
		background: #00c98d;
		color: #18181b;
		font: inherit;
		font-size: 14px;
		font-weight: 500;
		cursor: pointer;
	}

	button:disabled {
		opacity: 0.6;
		cursor: default;
	}

	button:focus-visible {
		outline: 2px solid #00c98d;
		outline-offset: 2px;
	}

	pre {
		margin: 0;
		padding: 16px;
		border: 1px solid light-dark(#d4d4d8, #3f3f46);
		border-radius: 6px;
		background: light-dark(#fff, #18181b);
		font-size: 14px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
</style>
