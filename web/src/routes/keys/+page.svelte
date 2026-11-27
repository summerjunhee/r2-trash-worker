<script lang="ts">
	import { onMount } from 'svelte';
	import { flip } from 'svelte/animate';
	import { fade } from 'svelte/transition';
	import Key from 'phosphor-svelte/lib/Key';
	import PencilSimple from 'phosphor-svelte/lib/PencilSimple';
	import Trash from 'phosphor-svelte/lib/Trash';
	import Warning from 'phosphor-svelte/lib/Warning';
	import { api, type GatewayKey, type IssuedKey } from '../../lib/api';
	import { clock } from '../../lib/clock.svelte';
	import BucketPicker from '../../lib/components/BucketPicker.svelte';
	import CopyButton from '../../lib/components/CopyButton.svelte';
	import EmptyState from '../../lib/components/EmptyState.svelte';
	import Pill from '../../lib/components/Pill.svelte';
	import { absolute, ago, remaining } from '../../lib/format';
	import { toasts } from '../../lib/toast.svelte';

	const ALL = '*';
	const PERIODS = [
		{ days: 7, label: '7일' },
		{ days: 30, label: '30일' },
		{ days: 90, label: '90일' },
		{ days: 365, label: '1년' },
		{ days: null, label: '만료 없음' }
	];
	const endpoint = `${location.origin}/s3`;

	let buckets = $state<string[]>([]);
	let keys = $state<GatewayKey[]>([]);
	let loading = $state(true);
	let failure = $state<string | null>(null);

	let label = $state('');
	let picked = $state<string[]>([]);
	let access = $state<GatewayKey['access']>('readwrite');
	let expiresInDays = $state<number | null>(90);
	let errors = $state<{ label?: string; buckets?: string }>({});
	let issuing = $state(false);
	let issued = $state<IssuedKey | null>(null);

	let confirmId = $state<string | null>(null);
	let cancelButton = $state<HTMLButtonElement>();
	let lastTrigger: HTMLElement | null = null;
	let revealPanel = $state<HTMLElement>();
	let labelInput = $state<HTMLInputElement>();

	const message = (err: unknown) => (err instanceof Error ? err.message : '알 수 없는 오류가 났습니다');

	const expired = (key: GatewayKey) => !!key.expiresAt && Date.parse(key.expiresAt) <= clock.now;

	const envLines = (key: IssuedKey) =>
		[
			`export AWS_ACCESS_KEY_ID=${key.accessKeyId}`,
			`export AWS_SECRET_ACCESS_KEY=${key.secretAccessKey}`,
			'export AWS_DEFAULT_REGION=auto'
		].join('\n');

	async function load() {
		loading = true;
		try {
			[buckets, keys] = await Promise.all([api.buckets(), api.keys()]);
			failure = null;
		} catch (err) {
			failure = message(err);
		} finally {
			loading = false;
		}
	}

	async function issue(event: SubmitEvent) {
		event.preventDefault();
		errors = {
			label: label.trim() ? undefined : '키를 구분할 이름을 적어 주세요. 누구에게 내준 키인지 알아볼 수 있으면 됩니다.',
			buckets: picked.length ? undefined : '접근할 버킷을 하나 이상 골라 주세요.'
		};
		if (errors.label) return labelInput?.focus();
		if (errors.buckets) return;

		issuing = true;
		try {
			issued = await api.issueKey({ label: label.trim(), buckets: picked, access, expiresInDays });
			label = '';
			picked = [];
			keys = await api.keys();
		} catch (err) {
			toasts.push({ tone: 'error', text: `발급하지 못했습니다. ${message(err)}` });
		} finally {
			issuing = false;
		}
	}

	async function revoke(key: GatewayKey) {
		confirmId = null;
		try {
			await api.revokeKey(key.accessKeyId);
			toasts.push({ tone: 'ok', text: `폐기했습니다: ${key.label}` });
			keys = await api.keys();
		} catch (err) {
			toasts.push({ tone: 'error', text: `폐기하지 못했습니다. ${message(err)}` });
		}
	}

	// 권한을 바꾸는 중인 키
	let editing = $state<{ id: string; buckets: string[]; access: GatewayKey['access'] } | null>(null);
	let saving = $state(false);

	function startEdit(key: GatewayKey, trigger: HTMLElement) {
		lastTrigger = trigger;
		confirmId = null;
		editing = { id: key.accessKeyId, buckets: [...key.buckets], access: key.access };
	}

	function cancelEdit() {
		editing = null;
		lastTrigger?.focus();
	}

	async function saveEdit(key: GatewayKey) {
		if (!editing || !editing.buckets.length) return;
		saving = true;
		try {
			await api.updateKey(key.accessKeyId, editing.buckets, editing.access);
			keys = await api.keys();
			toasts.push({ tone: 'ok', text: `권한을 바꿨습니다: ${key.label}. 바로 적용됩니다.` });
			cancelEdit();
		} catch (err) {
			toasts.push({ tone: 'error', text: `바꾸지 못했습니다. ${message(err)}` });
		} finally {
			saving = false;
		}
	}

	function cancelConfirm() {
		confirmId = null;
		lastTrigger?.focus();
	}

	onMount(load);

	$effect(() => {
		if (confirmId) cancelButton?.focus();
	});

	// 발급 직후 시크릿이 화면 밖에 있으면 놓치기 쉬워서 보이는 곳으로 옮긴다
	$effect(() => {
		if (issued) revealPanel?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
	});
</script>

<svelte:head>
	<title>접근 키 | R2 휴지통</title>
</svelte:head>

<header class="head">
	<h1>접근 키</h1>
	<p class="lead">
		고객에게 R2 원본 키 대신 이 키를 내주면, aws CLI로 지우거나 덮어써도 휴지통을 거칩니다.
	</p>
</header>

<form class="issue panel" onsubmit={issue} novalidate>
	<h2>새 키 발급</h2>

	<div class="group">
		<label for="key-label">이름</label>
		<div class="field">
			<input
				id="key-label"
				bind:this={labelInput}
				bind:value={label}
				maxlength="60"
				placeholder="예: 고객사 A 배포 담당"
				autocomplete="off"
				aria-invalid={errors.label ? 'true' : undefined}
				aria-describedby={errors.label ? 'label-error' : undefined}
				oninput={() => (errors = { ...errors, label: undefined })}
			/>
		</div>
		{#if errors.label}<p id="label-error" class="error" role="alert">{errors.label}</p>{/if}
	</div>

	<div class="group">
		<label for="bucket-input">접근할 버킷</label>
		<BucketPicker
			inputId="bucket-input"
			{buckets}
			{loading}
			bind:value={picked}
			all={ALL}
			invalid={!!errors.buckets}
			describedby={errors.buckets ? 'bucket-error' : undefined}
			onchange={() => (errors = { ...errors, buckets: undefined })}
		/>
		{#if errors.buckets}<p id="bucket-error" class="error" role="alert">{errors.buckets}</p>{/if}
	</div>

	<div class="group" role="group" aria-labelledby="access-title">
		<span id="access-title" class="label">권한</span>
		<div class="seg">
			<button type="button" aria-pressed={access === 'readwrite'} onclick={() => (access = 'readwrite')}>
				읽기와 쓰기
			</button>
			<button type="button" aria-pressed={access === 'read'} onclick={() => (access = 'read')}>읽기 전용</button>
		</div>
		<p class="hint">
			{access === 'readwrite'
				? '올리고, 덮어쓰고, 지울 수 있습니다. 지우거나 덮어쓴 파일은 휴지통에 보관됩니다.'
				: '목록과 내려받기만 됩니다. 올리거나 지우는 요청은 거절됩니다.'}
		</p>
	</div>

	<div class="group" role="group" aria-labelledby="period-title">
		<span id="period-title" class="label">사용 기간</span>
		<div class="seg periods">
			{#each PERIODS as period (period.label)}
				<button type="button" aria-pressed={expiresInDays === period.days} onclick={() => (expiresInDays = period.days)}>
					{period.label}
				</button>
			{/each}
		</div>
		<p class="hint">
			{expiresInDays === null
				? '폐기하기 전까지 계속 쓸 수 있습니다.'
				: '기간이 지나면 CLI 요청과 웹 로그인이 자동으로 거절됩니다.'}
		</p>
	</div>

	<div class="submit">
		<button class="btn btn-primary" type="submit" disabled={issuing}>{issuing ? '발급하는 중' : '키 발급'}</button>
	</div>
</form>

{#if issued}
	<section class="reveal panel" bind:this={revealPanel} aria-labelledby="reveal-title">
		<h2 id="reveal-title">시크릿은 지금만 볼 수 있습니다</h2>
		<p class="lead">
			이 창을 닫으면 다시 볼 수 없습니다. 잃어버리면 키를 폐기하고 새로 발급해야 합니다.
		</p>

		<dl class="creds">
			<div class="cred">
				<dt>액세스 키 ID</dt>
				<dd class="mono">{issued.accessKeyId}</dd>
				<CopyButton text={issued.accessKeyId} label="액세스 키 ID 복사" />
			</div>
			<div class="cred">
				<dt>시크릿 액세스 키</dt>
				<dd class="mono">{issued.secretAccessKey}</dd>
				<CopyButton text={issued.secretAccessKey} label="시크릿 액세스 키 복사" />
			</div>
		</dl>

		<p class="lead">
			{issued.expiresAt ? `${absolute(issued.expiresAt)}에 만료됩니다.` : '만료 없이 폐기할 때까지 쓸 수 있습니다.'}
		</p>

		<div class="code">
			<pre class="mono">{envLines(issued)}</pre>
			<CopyButton text={envLines(issued)} label="환경변수 3줄 복사" done="환경변수 설정을 복사했습니다" />
		</div>

		<div class="reveal-foot">
			<button class="btn btn-soft" type="button" onclick={() => (issued = null)}>확인했습니다</button>
		</div>
	</section>
{/if}

<section class="listing" aria-labelledby="list-title">
	<h2 id="list-title">발급한 키</h2>

	{#if failure}
		<EmptyState title="키 목록을 불러오지 못했습니다" text={failure}>
			{#snippet icon()}<Warning size={24} aria-hidden="true" />{/snippet}
			{#snippet actions()}
				<button class="btn btn-primary" type="button" onclick={load}>다시 시도</button>
			{/snippet}
		</EmptyState>
	{:else if loading}
		<div class="skeletons" aria-hidden="true">
			{#each [0, 1] as n (n)}
				<div class="skeleton" style="height: 4rem"></div>
			{/each}
		</div>
	{:else if keys.length === 0}
		<EmptyState title="아직 발급한 키가 없습니다" text="위에서 이름과 버킷을 정해 첫 키를 발급해 보세요.">
			{#snippet icon()}<Key size={24} aria-hidden="true" />{/snippet}
		</EmptyState>
	{:else}
		<ul class="rows">
			{#each keys as key (key.accessKeyId)}
				<li animate:flip={{ duration: 220 }} transition:fade|local={{ duration: 160 }}>
					<div class="row" class:revoked={key.revokedAt || expired(key)}>
						<div class="who">
							<strong>{key.label}</strong>
							<span class="mono id">{key.accessKeyId}</span>
						</div>
						<div class="scope">
							<Pill tone={key.access === 'read' ? 'neutral' : 'accent'}>
								{key.access === 'read' ? '읽기 전용' : '읽기와 쓰기'}
							</Pill>
							{#each key.buckets as name (name)}
								<span class="bucket mono">{name === ALL ? '모든 버킷' : name}</span>
							{/each}
						</div>
						<div class="meta">
							{#if key.revokedAt}
								폐기 {ago(key.revokedAt, clock.now)}
							{:else}
								<span>발급 {ago(key.createdAt, clock.now)}</span>
								<span title={key.expiresAt ? absolute(key.expiresAt) : undefined}>
									{!key.expiresAt ? '만료 없음' : expired(key) ? '기간 지남' : remaining(key.expiresAt, clock.now)}
								</span>
							{/if}
						</div>
						<div class="actions">
							{#if key.revokedAt}
								<Pill tone="danger">폐기됨</Pill>
							{:else if expired(key)}
								<Pill tone="warn">만료됨</Pill>
							{:else}
								<button
									class="btn btn-quiet btn-icon"
									type="button"
									aria-label="{key.label} 권한 수정"
									title="권한 수정"
									aria-expanded={editing?.id === key.accessKeyId}
									onclick={(event) => startEdit(key, event.currentTarget)}
								>
									<PencilSimple size={18} aria-hidden="true" />
								</button>
								<button
									class="btn btn-danger-quiet btn-icon"
									type="button"
									aria-label="{key.label} 폐기"
									title="폐기"
									onclick={(event) => {
										lastTrigger = event.currentTarget;
										confirmId = key.accessKeyId;
									}}
								>
									<Trash size={18} aria-hidden="true" />
								</button>
							{/if}
						</div>
						{#if editing?.id === key.accessKeyId}
							<div class="edit">
								<div class="group">
									<label for="edit-{key.accessKeyId}">접근할 버킷</label>
									<BucketPicker inputId="edit-{key.accessKeyId}" {buckets} bind:value={editing.buckets} all={ALL} />
								</div>
								<div class="group" role="group" aria-label="권한">
									<span class="label">권한</span>
									<div class="seg">
										<button type="button" aria-pressed={editing.access === 'readwrite'} onclick={() => editing && (editing.access = 'readwrite')}>
											읽기와 쓰기
										</button>
										<button type="button" aria-pressed={editing.access === 'read'} onclick={() => editing && (editing.access = 'read')}>
											읽기 전용
										</button>
									</div>
								</div>
								<p class="hint">키 ID와 시크릿, 만료 시각은 그대로입니다. 저장하면 CLI와 웹에 바로 적용됩니다.</p>
								<div class="confirm-actions">
									<button class="btn btn-soft" type="button" onclick={cancelEdit}>취소</button>
									<button class="btn btn-primary" type="button" disabled={saving || !editing.buckets.length} onclick={() => saveEdit(key)}>
										{saving ? '저장하는 중' : '저장'}
									</button>
								</div>
							</div>
						{/if}
						{#if confirmId === key.accessKeyId}
							<div
								class="confirm"
								role="alertdialog"
								aria-label="키 폐기 확인"
								tabindex="-1"
								onkeydown={(e) => e.key === 'Escape' && cancelConfirm()}
							>
								<p>폐기하면 이 키로 보낸 요청이 바로 거절됩니다. 되돌릴 수 없습니다.</p>
								<div class="confirm-actions">
									<button bind:this={cancelButton} class="btn btn-soft" type="button" onclick={cancelConfirm}>취소</button>
									<button class="btn btn-danger" type="button" onclick={() => revoke(key)}>폐기</button>
								</div>
							</div>
						{/if}
					</div>
				</li>
			{/each}
		</ul>
	{/if}
</section>

<section class="usage panel" aria-labelledby="usage-title">
	<h2 id="usage-title">CLI에서 쓰기</h2>
	<p class="lead">주소만 바꾸면 평소 쓰던 명령이 그대로 동작합니다.</p>
	<div class="code">
		<pre class="mono">aws s3 ls s3://&lt;버킷&gt;/ --endpoint-url {endpoint}
aws s3 cp ./a.txt s3://&lt;버킷&gt;/a.txt --endpoint-url {endpoint}
aws s3 rm s3://&lt;버킷&gt;/a.txt --endpoint-url {endpoint}</pre>
		<CopyButton
			text={`aws s3 ls s3://<버킷>/ --endpoint-url ${endpoint}\naws s3 cp ./a.txt s3://<버킷>/a.txt --endpoint-url ${endpoint}\naws s3 rm s3://<버킷>/a.txt --endpoint-url ${endpoint}`}
			label="CLI 명령 복사"
			done="명령을 복사했습니다"
		/>
	</div>
	<p class="hint">
		큰 파일(수백 MB 이상)을 지우거나 덮어쓸 때는 휴지통에 복사하는 시간이 걸립니다. 명령 끝에
		<code class="mono">--cli-read-timeout 600</code>을 붙여 주세요. 5GB를 넘는 파일은 지우거나 덮어쓸 수 없습니다.
	</p>
	<p class="hint">
		이 키로 한 삭제와 덮어쓰기만 휴지통에 보관됩니다. R2 원본 키나 대시보드로 지운 파일은 복구할 수 없습니다.
	</p>
</section>

<style>
	.head {
		margin-bottom: 1.25rem;
	}

	.lead {
		margin-top: 0.25rem;
		color: var(--text-2);
		text-wrap: pretty;
	}

	h2 {
		font-size: 1rem;
		font-weight: 650;
	}

	.issue,
	.reveal,
	.usage {
		display: grid;
		gap: 1.1rem;
		padding: 1.15rem;
		margin-bottom: 1.5rem;
	}

	.group {
		display: grid;
		gap: 0.45rem;
	}

	label,
	.label {
		font-size: 0.8125rem;
		font-weight: 600;
	}

	.hint {
		color: var(--text-2);
		font-size: 0.8125rem;
		line-height: 1.55;
		text-wrap: pretty;
	}

	.error {
		color: var(--danger-ink);
		font-size: 0.8125rem;
		line-height: 1.5;
	}

	.seg {
		display: inline-flex;
		justify-self: start;
		gap: 0.15rem;
		padding: 0.2rem;
		border-radius: var(--radius-control);
		background: var(--surface-3);
	}

	.seg button {
		min-height: 2.1rem;
		padding: 0 0.85rem;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: var(--text-2);
		font-size: 0.8125rem;
		font-weight: 600;
		white-space: nowrap;
		cursor: pointer;
		transition:
			background-color 160ms var(--ease),
			color 160ms var(--ease);
	}

	.seg button[aria-pressed='true'] {
		background: var(--surface);
		color: var(--text);
		box-shadow: var(--shadow);
	}

	/* 선택지가 다섯 개라 좁은 폭에서는 줄을 바꾼다 */
	.periods {
		flex-wrap: wrap;
	}

	.submit {
		display: flex;
	}

	/* 시크릿은 한 번만 보이는 값이라 주의 톤(만료 임박과 같은 호박색)을 쓴다 */
	.reveal {
		background: var(--warn-soft);
		color: var(--warn-ink);
	}

	.reveal .lead {
		margin-top: 0;
		color: inherit;
	}

	.creds {
		display: grid;
		gap: 0.6rem;
		margin: 0;
	}

	.cred {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: 0.15rem 0.75rem;
		padding: 0.7rem 0.8rem;
		border-radius: var(--radius-control);
		background: var(--surface);
		color: var(--text);
	}

	.cred dt {
		grid-column: 1;
		color: var(--text-2);
		font-size: 0.75rem;
		font-weight: 600;
	}

	.cred dd {
		grid-column: 1;
		margin: 0;
		user-select: all;
	}

	.cred :global(.copy) {
		grid-column: 2;
		grid-row: 1 / span 2;
	}

	.code {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: start;
		gap: 0.75rem;
		padding: 0.8rem;
		border-radius: var(--radius-control);
		background: var(--surface-2);
		color: var(--text);
	}

	.reveal .code {
		background: var(--surface);
	}

	/* 명령은 줄이 끊기면 읽기 어려워서 한 줄을 지키고 넘치면 가로로 민다 */
	.code pre {
		margin: 0;
		min-width: 0;
		overflow-x: auto;
		line-height: 1.7;
		white-space: pre;
		overflow-wrap: normal;
		user-select: all;
		scrollbar-width: thin;
	}

	.reveal-foot {
		display: flex;
		justify-content: flex-end;
	}

	.listing {
		margin-bottom: 1.5rem;
	}

	.listing h2 {
		margin-bottom: 0.6rem;
	}

	.skeletons {
		display: grid;
		gap: 0.5rem;
	}

	.rows {
		display: grid;
		gap: 0.15rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.row {
		display: grid;
		grid-template-columns: minmax(0, 1.1fr) minmax(0, 1.6fr) 8rem 5.5rem;
		align-items: center;
		gap: 0.5rem 1rem;
		padding: 0.8rem 1rem;
		border-radius: var(--radius-panel);
		transition: background-color 160ms var(--ease);
	}

	.row:hover {
		background: var(--surface-2);
	}

	.row.revoked .who,
	.row.revoked .scope,
	.row.revoked .meta {
		opacity: 0.6;
	}

	.who {
		display: grid;
		min-width: 0;
	}

	.id {
		color: var(--text-2);
	}

	.scope {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem;
	}

	.bucket {
		padding: 0.1rem 0.6rem;
		border-radius: var(--radius-pill);
		background: var(--surface-3);
		color: var(--text-2);
		font-size: 0.75rem;
		font-weight: 600;
	}

	.meta {
		color: var(--text-2);
		font-size: 0.8125rem;
	}

	.actions {
		display: flex;
		justify-content: flex-end;
	}

	.confirm {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		grid-column: 1 / -1;
		padding: 0.7rem 0.85rem;
		border-radius: var(--radius-control);
		background: var(--danger-soft);
		color: var(--danger-ink);
	}

	.confirm-actions {
		display: flex;
		gap: 0.5rem;
	}

	@media (max-width: 720px) {
		.issue,
		.reveal,
		.usage {
			padding: 1rem;
		}

		.code {
			grid-template-columns: minmax(0, 1fr);
		}

		.rows {
			gap: 0.6rem;
		}

		.row {
			grid-template-columns: minmax(0, 1fr) auto;
			background: var(--surface);
			box-shadow: var(--shadow);
		}

		.row:hover {
			background: var(--surface);
		}

		.who,
		.scope,
		.meta {
			grid-column: 1;
		}

		.actions {
			grid-column: 2;
			grid-row: 1;
		}
	}

	.meta span {
		display: block;
	}

	.edit {
		display: grid;
		grid-column: 1 / -1;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.85rem;
		padding: 1rem;
		border-radius: var(--radius-panel);
		background: var(--surface);
		box-shadow: var(--shadow);
		cursor: default;
	}

	.edit {
		min-width: 0;
	}

	.edit .group {
		grid-template-columns: minmax(0, 1fr);
		min-width: 0;
	}

	.edit .confirm-actions {
		justify-content: flex-end;
	}
</style>
