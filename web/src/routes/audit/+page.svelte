<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import ArrowsClockwise from 'phosphor-svelte/lib/ArrowsClockwise';
	import ListMagnifyingGlass from 'phosphor-svelte/lib/ListMagnifyingGlass';
	import MagnifyingGlass from 'phosphor-svelte/lib/MagnifyingGlass';
	import Warning from 'phosphor-svelte/lib/Warning';
	import { api, type AuditAction, type AuditEntry } from '../../lib/api';
	import EmptyState from '../../lib/components/EmptyState.svelte';
	import Pager from '../../lib/components/Pager.svelte';
	import Pill from '../../lib/components/Pill.svelte';
	import { exact } from '../../lib/format';

	const ACTIONS: Record<AuditAction, { label: string; tone: 'neutral' | 'accent' | 'warn' | 'danger' }> = {
		delete: { label: '삭제', tone: 'warn' },
		overwrite: { label: '덮어쓰기', tone: 'warn' },
		restore: { label: '복구', tone: 'accent' },
		purge: { label: '영구 삭제', tone: 'danger' },
		login: { label: '로그인', tone: 'neutral' },
		'login-failed': { label: '로그인 실패', tone: 'danger' },
		'key-issue': { label: '키 발급', tone: 'neutral' },
		'key-revoke': { label: '키 폐기', tone: 'neutral' },
		'key-scope': { label: '권한 변경', tone: 'neutral' }
	};
	const VIA = { api: '웹/API', s3: 'S3 CLI', system: '자동' };
	const BLOCK_PAGES = 10;

	let entries = $state<AuditEntry[]>([]);
	let total = $state(0);
	let pageSize = $state(20);
	let pageNumber = $state(1);
	let search = $state('');
	let query = $state('');
	let action = $state('');
	let loading = $state(true);
	let failure = $state<string | null>(null);
	let latest = 0;

	const pageCount = $derived(Math.max(1, Math.ceil(total / pageSize)));
	const blockFirst = $derived(Math.floor((pageNumber - 1) / BLOCK_PAGES) * BLOCK_PAGES + 1);
	const filtered = $derived(query !== '' || action !== '');

	const who = (e: AuditEntry) => {
		if (e.actor === 'admin') return '운영자';
		if (e.actor === 'system') return '시스템';
		if (e.actor === 'unknown') return '알 수 없음';
		return e.actorLabel ?? e.actor;
	};

	async function load() {
		const mine = ++latest;
		loading = true;
		try {
			const next = await api.audit({ page: pageNumber, q: query, action });
			if (mine !== latest) return;
			entries = next.entries;
			total = next.total;
			pageSize = next.pageSize;
			failure = null;
		} catch (err) {
			if (mine !== latest) return;
			failure = err instanceof Error ? err.message : '알 수 없는 오류가 났습니다';
		} finally {
			if (mine === latest) loading = false;
		}
	}

	function go(page: number) {
		pageNumber = page;
		load();
	}

	$effect(() => {
		const text = search.trim();
		const id = setTimeout(() => (query = text), 250);
		return () => clearTimeout(id);
	});

	// 조건이 바뀌면 첫 쪽부터 다시 읽는다
	$effect(() => {
		void [query, action];
		untrack(() => go(1));
	});

	onMount(() => () => latest++);
</script>

<svelte:head>
	<title>감사 기록 | R2 휴지통</title>
</svelte:head>

<header class="head">
	<div>
		<h1>감사 기록</h1>
		<p class="lead">누가 어디에서 지우고 되돌렸는지 남깁니다. 운영자만 볼 수 있고 90일 동안 보관합니다.</p>
	</div>
	<button class="btn btn-soft" type="button" onclick={load} disabled={loading}>
		<ArrowsClockwise size={18} aria-hidden="true" />
		새로고침
	</button>
</header>

<div class="tools">
	<label class="field search">
		<MagnifyingGlass size={18} aria-hidden="true" />
		<span class="sr-only">키 이름, 키 ID, IP, 파일 경로 검색</span>
		<input type="search" placeholder="키 이름, IP, 파일 경로 검색" bind:value={search} />
	</label>
	<label class="field">
		<span class="sr-only">작업 종류</span>
		<select bind:value={action}>
			<option value="">모든 작업</option>
			{#each Object.entries(ACTIONS) as [value, item] (value)}
				<option {value}>{item.label}</option>
			{/each}
		</select>
	</label>
</div>

{#if failure}
	<EmptyState title="감사 기록을 불러오지 못했습니다" text={failure}>
		{#snippet icon()}<Warning size={24} aria-hidden="true" />{/snippet}
		{#snippet actions()}
			<button class="btn btn-primary" type="button" onclick={load}>다시 시도</button>
		{/snippet}
	</EmptyState>
{:else if loading && entries.length === 0}
	<div class="skeletons" aria-hidden="true">
		{#each [0, 1, 2, 3] as n (n)}
			<div class="skeleton" style="height: 3.5rem"></div>
		{/each}
	</div>
{:else if entries.length === 0}
	<EmptyState
		title={filtered ? '조건에 맞는 기록이 없습니다' : '아직 기록이 없습니다'}
		text={filtered ? '검색어를 줄이거나 작업 종류를 바꿔 보세요.' : '파일을 지우거나 복구하면 여기에 남습니다.'}
	>
		{#snippet icon()}<ListMagnifyingGlass size={24} aria-hidden="true" />{/snippet}
	</EmptyState>
{:else}
	<p class="count num" aria-live="polite">전체 {total.toLocaleString('ko-KR')}건</p>
	<ul class="rows" aria-busy={loading}>
		{#each entries as e (e.id)}
			<li class="row">
				<time class="num" datetime={e.at}>{exact(e.at)}</time>
				<span class="action"><Pill tone={ACTIONS[e.action]?.tone ?? 'neutral'}>{ACTIONS[e.action]?.label ?? e.action}</Pill></span>
				<div class="who">
					<strong>{who(e)}</strong>
					{#if e.actorLabel}<span class="mono sub">{e.actor}</span>{/if}
				</div>
				<div class="target">
					{#if e.key}<span class="mono">{e.bucket}/{e.key}</span>{/if}
					{#if e.detail}<span class="sub">{e.detail}</span>{/if}
				</div>
				<div class="origin">
					<span class="mono">{e.ip ?? 'IP 없음'}</span>
					<span class="sub" title={e.userAgent ?? undefined}>{VIA[e.via]}{e.userAgent ? ` · ${e.userAgent.split(' ')[0]}` : ''}</span>
				</div>
			</li>
		{/each}
	</ul>
	{#if pageCount > 1}
		<Pager
			first={blockFirst}
			count={Math.min(BLOCK_PAGES, pageCount - blockFirst + 1)}
			current={pageNumber}
			{pageSize}
			hasPrev={blockFirst > 1}
			hasNext={blockFirst + BLOCK_PAGES <= pageCount}
			busy={loading}
			onpage={go}
			onprev={() => go(blockFirst - 1)}
			onnext={() => go(blockFirst + BLOCK_PAGES)}
		/>
	{/if}
{/if}

<style>
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.75rem;
		margin-bottom: 1.25rem;
	}

	.lead {
		margin-top: 0.25rem;
		color: var(--text-2);
		text-wrap: pretty;
	}

	.tools {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-bottom: 1rem;
	}

	.search {
		flex: 1 1 16rem;
	}

	.count {
		margin-bottom: 0.5rem;
		color: var(--text-2);
		font-size: 0.8125rem;
	}

	.skeletons,
	.rows {
		display: grid;
		gap: 0.15rem;
	}

	.rows {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.row {
		display: grid;
		grid-template-columns: 8rem 6rem minmax(0, 1fr) minmax(0, 2fr) minmax(0, 1.2fr);
		align-items: center;
		gap: 0.25rem 1rem;
		padding: 0.65rem 1rem;
		border-radius: var(--radius-panel);
		transition: background-color 160ms var(--ease);
	}

	.row:hover {
		background: var(--surface-2);
	}

	time {
		color: var(--text-2);
		font-size: 0.8125rem;
	}

	.who,
	.target,
	.origin {
		display: grid;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.sub {
		color: var(--text-2);
		font-size: 0.75rem;
	}

	@media (max-width: 1279px) {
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

		time {
			grid-row: 1;
			grid-column: 1;
		}

		.action {
			grid-row: 1;
			grid-column: 2;
		}

		.who,
		.target,
		.origin {
			grid-column: 1 / -1;
		}
	}
</style>
