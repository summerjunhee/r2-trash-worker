<script lang="ts">
	import { tick } from 'svelte';
	import Eye from 'phosphor-svelte/lib/Eye';
	import EyeSlash from 'phosphor-svelte/lib/EyeSlash';
	import IdentificationCard from 'phosphor-svelte/lib/IdentificationCard';
	import LockKey from 'phosphor-svelte/lib/LockKey';
	import Recycle from 'phosphor-svelte/lib/Recycle';
	import { api, ApiError } from '../api';
	import { auth } from '../auth.svelte';

	type Mode = 'key' | 'admin';

	let mode = $state<Mode>('key');
	let accessKeyId = $state('');
	let secret = $state('');
	let shown = $state(false);
	let busy = $state(false);
	let error = $state('');
	let idInput = $state<HTMLInputElement>();
	let secretInput = $state<HTMLInputElement>();

	const secretName = $derived(mode === 'key' ? '시크릿 액세스 키' : '관리자 토큰');

	async function pick(next: Mode) {
		mode = next;
		secret = '';
		shown = false;
		error = '';
		await tick();
		(next === 'key' ? idInput : secretInput)?.focus();
	}

	function fail(text: string, field = secretInput) {
		error = text;
		field?.focus();
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (mode === 'key' && !accessKeyId.trim()) return fail('접근 키 ID를 입력해 주세요.', idInput);
		if (!secret.trim()) return fail(`${secretName}를 입력해 주세요.`.replace('토큰를', '토큰을'));
		busy = true;
		error = '';
		try {
			auth.set(
				mode === 'key'
					? await api.keyLogin(accessKeyId.trim(), secret.trim())
					: await api.adminLogin(secret.trim())
			);
		} catch (err) {
			if (err instanceof ApiError && err.status === 401) {
				fail(
					mode === 'key'
						? '접근 키 ID나 시크릿이 맞지 않습니다. 폐기된 키라면 운영자에게 새 키를 요청해 주세요.'
						: '관리자 토큰이 맞지 않습니다. 값을 다시 확인해 주세요.'
				);
			} else {
				fail('서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.');
			}
		} finally {
			busy = false;
		}
	}
</script>

<div class="stage">
	<form class="gate panel" onsubmit={submit} novalidate>
		<div class="brand">
			<span class="mark" aria-hidden="true"><Recycle size={20} weight="bold" /></span>
			<span class="name">R2 휴지통</span>
		</div>

		<h1>로그인</h1>

		<div class="modes" role="group" aria-label="로그인 방식">
			<button type="button" aria-pressed={mode === 'key'} onclick={() => pick('key')}>접근 키</button>
			<button type="button" aria-pressed={mode === 'admin'} onclick={() => pick('admin')}>운영자</button>
		</div>

		<p class="lead">
			{mode === 'key'
				? '발급받은 접근 키로 로그인하면 허용된 버킷의 휴지통과 파일을 볼 수 있습니다.'
				: '관리자 토큰으로 모든 버킷과 접근 키를 관리합니다.'}
		</p>

		{#if mode === 'key'}
			<div class="group">
				<label for="key-id">접근 키 ID</label>
				<div class="field">
					<IdentificationCard size={18} aria-hidden="true" />
					<input
						id="key-id"
						class="mono"
						name="username"
						bind:this={idInput}
						bind:value={accessKeyId}
						type="text"
						autocomplete="username"
						autocapitalize="off"
						spellcheck="false"
						aria-describedby={error ? 'login-error' : undefined}
					/>
				</div>
			</div>
		{/if}

		<div class="group">
			<label for="secret">{secretName}</label>
			<div class="field">
				<LockKey size={18} aria-hidden="true" />
				<input
					id="secret"
					name="password"
					bind:this={secretInput}
					bind:value={secret}
					type={shown ? 'text' : 'password'}
					autocomplete="current-password"
					autocapitalize="off"
					spellcheck="false"
					aria-invalid={error ? 'true' : undefined}
					aria-describedby={error ? 'login-error' : undefined}
				/>
				<button
					class="btn btn-quiet btn-icon reveal"
					type="button"
					aria-label={shown ? '입력한 값 가리기' : '입력한 값 보기'}
					aria-pressed={shown}
					onclick={() => (shown = !shown)}
				>
					{#if shown}<EyeSlash size={18} aria-hidden="true" />{:else}<Eye size={18} aria-hidden="true" />{/if}
				</button>
			</div>
			{#if error}
				<p id="login-error" class="error" role="alert">{error}</p>
			{/if}
		</div>

		<button class="btn btn-primary submit" type="submit" disabled={busy}>{busy ? '확인하는 중' : '로그인'}</button>
	</form>
</div>

<style>
	.stage {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		place-items: center;
		min-height: 100dvh;
		padding: 1.25rem;
	}

	.gate {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1rem;
		width: min(100%, 25rem);
		padding: 1.75rem 1.5rem 1.5rem;
	}

	.brand {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		margin-bottom: 0.5rem;
	}

	.mark {
		display: grid;
		place-items: center;
		width: 2.25rem;
		height: 2.25rem;
		border-radius: var(--radius-control);
		background: var(--accent);
		color: var(--on-accent);
	}

	.name {
		font-weight: 700;
		letter-spacing: -0.02em;
	}

	.modes {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.15rem;
		padding: 0.2rem;
		border-radius: var(--radius-control);
		background: var(--surface-3);
	}

	.modes button {
		min-height: 2.5rem;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: var(--text-2);
		font-size: 0.8125rem;
		font-weight: 600;
		cursor: pointer;
		transition:
			background-color 160ms var(--ease),
			color 160ms var(--ease);
	}

	.modes button:hover {
		color: var(--text);
	}

	.modes button[aria-pressed='true'] {
		background: var(--surface);
		color: var(--text);
		box-shadow: var(--shadow);
	}

	.lead {
		color: var(--text-2);
		text-wrap: pretty;
	}

	.group {
		display: grid;
		gap: 0.4rem;
	}

	label {
		font-size: 0.8125rem;
		font-weight: 600;
	}

	.field {
		padding-right: 0.25rem;
	}

	.field input {
		min-width: 0;
		width: 100%;
	}

	.reveal {
		flex: none;
		width: 2.25rem;
		min-height: 2.25rem;
	}

	.error {
		color: var(--danger-ink);
		font-size: 0.8125rem;
		line-height: 1.5;
	}

	.submit {
		width: 100%;
		margin-top: 0.25rem;
	}
</style>
