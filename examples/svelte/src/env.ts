import { defineEnvVars } from '@sveltejs/kit/env';
import { building } from '$app/env';

const required = (value?: string) => {
	if (!value && !building) throw new Error('missing, see .env.example');
	return value ?? '';
};

export const variables = defineEnvVars({
	QSTASH_CURRENT_SIGNING_KEY: { schema: required },
	QSTASH_NEXT_SIGNING_KEY: { schema: required }
});
