<script setup lang="ts">
useHead({ title: "QStash with Nuxt", htmlAttrs: { lang: "en" } });
</script>

<template>
  <main class="mx-auto max-w-160 px-4 py-12">
    <NuxtRouteAnnouncer />
    <h1 class="text-2xl font-semibold">QStash with Nuxt</h1>
    <p class="mt-2 text-zinc-600 dark:text-zinc-400">
      The endpoint at
      <a class="underline underline-offset-4" href="/api/endpoint"><code>/api/endpoint</code></a>
      only accepts requests signed by QStash. Opening it in the browser is denied.
    </p>

    <p class="mt-8">Publish a message to call it:</p>
    <pre
      class="mt-2 overflow-x-auto rounded-md border border-zinc-300 bg-white p-4 text-sm dark:border-zinc-700 dark:bg-zinc-900"
      tabindex="0"
    ><code>curl -X POST "$QSTASH_URL/v2/publish/http://localhost:3000/api/endpoint" \
  -H "Authorization: Bearer $QSTASH_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"message":"Hello, World!"}'</code></pre>
  </main>
</template>
