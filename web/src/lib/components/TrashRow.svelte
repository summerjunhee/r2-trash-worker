<script lang="ts">
	import ArrowCounterClockwise from 'phosphor-svelte/lib/ArrowCounterClockwise';
	import Eye from 'phosphor-svelte/lib/Eye';
	import EyeSlash from 'phosphor-svelte/lib/EyeSlash';
	import Trash from 'phosphor-svelte/lib/Trash';
	import type { TrashEntry } from '../api';
	import { auth } from '../auth.svelte';
	import { clock } from '../clock.svelte';
	import { absolute, ago, exact, fileIdOf, formatBytes, remaining, shortId, splitPath } from '../format';
	import FileGlyph from './FileGlyph.svelte';
	import PathLabel from './PathLabel.svelte';
	import Pill from './Pill.svelte';
	import VersionId from './VersionId.svelte';
	import Viewer from './Viewer.svelte';
	import { api } from '../api';

	let {
		entry,
		open,
		busy,
		base,
		nested = false,
		ontoggle,
		onrestore,
		onpurge
	}: {
		entry: TrashEntry;
		open: boolean;
		busy: boolean;
		// 폴더로 들어와 보는 중이면 그 경로. 버킷과 경로를 다시 적지 않고 이름만 보여 준다.
		base?: string;
		// 같은 파일의 보관본 묶음 안에 있는 행. 이름 대신 보관 시각을 제목으로 쓴다.
		nested?: boolean;
		ontoggle: () => void;
		onrestore: () => void;
		onpurge: () => void;
	} = $props();

	let confirming = $state(false);
	let cancelButton = $state<HTMLButtonElement>();
	let deleteButton = $state<HTMLButtonElement>();

	const alive = $derived(entry.status === 'trashed' || entry.status === 'expiring');
	const name = $derived(splitPath(entry.key).name);
	const reason = $derived(entry.reason === 'delete' ? '삭제' : '덮어쓰기');

	// 기본 상태(보관 중)는 모든 행에 붙이면 소음이라, 눈여겨볼 상태에만 배지를 단다
	const STATUS = {
		expiring: { label: '곧 삭제', tone: 'warn' },
		restored: { label: '복구됨', tone: 'accent' },
		purged: { label: '영구 삭제됨', tone: 'danger' }
	} as const;

	const flagged = $derived(
		entry.status === 'expiring' || entry.status === 'restored' || entry.status === 'purged'
			? STATUS[entry.status]
			: null
	);

	$effect(() => {
		if (confirming) cancelButton?.focus();
	});

	function cancel() {
		confirming = false;
		deleteButton?.focus();
	}
</script>

<div class="row">
	<div class="who">
		{#if !nested}<FileGlyph {name} contentType={entry.contentType} />{/if}
		<div class="body">
			<div class="where">
				{#if nested}
					<strong class="num">{exact(entry.trashedAt)} 보관</strong>
				{:else if base === undefined}
					<span class="bucket mono">{entry.bucket}</span>
					<PathLabel path={entry.key} />
				{:else}
					<PathLabel path={entry.key.slice(base.length)} />
				{/if}
			</div>
			<div class="meta">
				<VersionId id={fileIdOf(entry)} />
				<Pill>{reason}</Pill>
				{#if flagged}<Pill tone={flagged.tone}>{flagged.label}</Pill>{/if}
				<span class="num">{formatBytes(entry.size)}</span>
				{#if nested}
					<span>{ago(entry.trashedAt, clock.now)}</span>
				{:else}
					<span class="num">{exact(entry.trashedAt)} 보관 ({ago(entry.trashedAt, clock.now)})</span>
				{/if}
			</div>
		</div>
	</div>

	<span class="left num" class:soon={entry.status === 'expiring'}>
		{#if alive}{remaining(entry.expiresAt, clock.now)}{:else}<span aria-label="해당 없음">-</span>{/if}
	</span>

	<div class="actions">
		{#if alive && auth.canWrite}
			<button
				class="btn btn-tonal"
				type="button"
				aria-label="복구 {shortId(fileIdOf(entry))} {entry.bucket}/{entry.key}"
				disabled={busy}
				onclick={onrestore}
			>
				<ArrowCounterClockwise size={18} weight="bold" aria-hidden="true" />
				복구
			</button>
		{/if}
		<button
			class="btn btn-quiet btn-icon"
			type="button"
			aria-expanded={open}
			aria-label="{open ? '닫기' : '내용 보기'} {entry.key}"
			title={open ? '닫기' : '내용 보기'}
			onclick={ontoggle}
		>
			{#if open}<EyeSlash size={18} aria-hidden="true" />{:else}<Eye size={18} aria-hidden="true" />{/if}
		</button>
		{#if alive && auth.admin}
			<button
				bind:this={deleteButton}
				class="btn btn-danger-quiet btn-icon"
				type="button"
				aria-label="영구 삭제 {entry.key}"
				title="영구 삭제"
				disabled={busy}
				onclick={() => (confirming = true)}
			>
				<Trash size={18} aria-hidden="true" />
			</button>
		{/if}
	</div>

	{#if confirming}
		<div
			class="confirm"
			role="alertdialog"
			aria-label="영구 삭제 확인"
			tabindex="-1"
			onkeydown={(e) => e.key === 'Escape' && cancel()}
		>
			<p>보관본 <span class="mono">{shortId(fileIdOf(entry))}</span>를 영구 삭제할까요? 다시 되돌릴 수 없습니다.</p>
			<div class="confirm-actions">
				<button bind:this={cancelButton} class="btn btn-soft" type="button" onclick={cancel}>취소</button>
				<button
					class="btn btn-danger"
					type="button"
					disabled={busy}
					onclick={() => {
						confirming = false;
						onpurge();
					}}
				>
					영구 삭제
				</button>
			</div>
		</div>
	{/if}

	{#if open}
		<div class="detail">
			<dl>
				<div><dt>파일 ID</dt><dd class="mono">{fileIdOf(entry)}</dd></div>
				<div><dt>원본 위치</dt><dd class="mono">{entry.bucket}/{entry.key}</dd></div>
				<div><dt>휴지통 위치</dt><dd class="mono">{entry.trashKey}</dd></div>
				<div><dt>보관 이유</dt><dd>{entry.reason === 'delete' ? '파일을 삭제함' : '같은 이름으로 덮어씀'}</dd></div>
				<div><dt>보관한 시각</dt><dd>{absolute(entry.trashedAt)}</dd></div>
				<div><dt>영구 삭제 예정</dt><dd>{absolute(entry.expiresAt)}</dd></div>
			</dl>
			{#if entry.status === 'trashed' || entry.status === 'expiring'}
				<Viewer {name} size={entry.size} contentType={entry.contentType} load={() => api.trashBlob(entry.id)} />
			{:else}
				<p class="gone">휴지통에서 이미 나간 항목이라 볼 수 없습니다.</p>
			{/if}
		</div>
	{/if}
</div>

<style>
	.row {
		display: grid;
		grid-template-columns: var(--cols);
		align-items: center;
		gap: 0.5rem 1rem;
		padding: 0.7rem 1rem;
		border-radius: var(--radius-panel);
		transition: background-color 160ms var(--ease);
	}

	.row:hover {
		background: var(--surface-2);
	}

	.who {
		display: flex;
		align-items: center;
		gap: 0.8rem;
		min-width: 0;
	}

	.body {
		display: grid;
		gap: 0.3rem;
		min-width: 0;
	}

	.where {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.15rem 0.6rem;
		min-width: 0;
	}

	.bucket {
		padding: 0.05rem 0.5rem;
		border-radius: var(--radius-pill);
		background: var(--surface-3);
		color: var(--text-2);
		font-size: 0.75rem;
	}

	.meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 0.7rem;
		color: var(--text-2);
		font-size: 0.8125rem;
	}

	.left {
		color: var(--text-2);
		font-size: 0.875rem;
	}

	.left.soon {
		color: var(--warn-ink);
		font-weight: 600;
	}

	.actions {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 0.25rem;
	}

	.confirm,
	.detail {
		grid-column: 1 / -1;
	}

	.confirm {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0.6rem 0.6rem 0.6rem 1rem;
		border-radius: var(--radius-control);
		background: var(--danger-soft);
		color: var(--danger-ink);
		font-weight: 600;
	}

	.confirm-actions {
		display: flex;
		gap: 0.5rem;
	}

	.detail {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.75rem;
		padding-top: 0.5rem;
	}

	.gone {
		color: var(--text-2);
	}

	dl {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
		overflow-wrap: anywhere;
		gap: 0.7rem;
		margin: 0;
		align-content: start;
	}

	dt {
		color: var(--text-3);
		font-size: 0.75rem;
		font-weight: 600;
	}

	dd {
		margin: 0.1rem 0 0;
	}

	@media (max-width: 719px) {
		.row {
			grid-template-columns: minmax(0, 1fr);
			padding: 0.9rem;
			background: var(--surface);
			box-shadow: var(--shadow);
		}

		.row:hover {
			background: var(--surface);
		}

		.actions {
			justify-content: stretch;
		}

		.actions .btn-tonal {
			flex: 1;
		}

		.detail {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
