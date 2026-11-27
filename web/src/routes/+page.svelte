<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { flip } from 'svelte/animate';
	import { fade } from 'svelte/transition';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import ArrowCounterClockwise from 'phosphor-svelte/lib/ArrowCounterClockwise';
	import ArrowsClockwise from 'phosphor-svelte/lib/ArrowsClockwise';
	import Broom from 'phosphor-svelte/lib/Broom';
	import Trash from 'phosphor-svelte/lib/Trash';
	import CaretRight from 'phosphor-svelte/lib/CaretRight';
	import MagnifyingGlass from 'phosphor-svelte/lib/MagnifyingGlass';
	import Recycle from 'phosphor-svelte/lib/Recycle';
	import Warning from 'phosphor-svelte/lib/Warning';
	import { api, ApiError, type BucketUsage, type NewJob, type Status, type TrashEntry, type TrashFolder } from '../lib/api';
	import { auth } from '../lib/auth.svelte';
	import Breadcrumb from '../lib/components/Breadcrumb.svelte';
	import BucketPicker from '../lib/components/BucketPicker.svelte';
	import EmptyState from '../lib/components/EmptyState.svelte';
	import FolderGlyph from '../lib/components/FolderGlyph.svelte';
	import Pager from '../lib/components/Pager.svelte';
	import TrashUsage from '../lib/components/TrashUsage.svelte';
	import TrashRow from '../lib/components/TrashRow.svelte';
	import VersionGroup from '../lib/components/VersionGroup.svelte';
	import { fileIdOf, formatBytes, shortId } from '../lib/format';
	import { toasts } from '../lib/toast.svelte';
	import { tasks } from '../lib/tasks.svelte';
	import { jobs } from '../lib/jobs.svelte';

	type View = 'alive' | 'expiring' | 'purged';

	const views: { value: View; label: string }[] = [
		{ value: 'alive', label: '보관 중' },
		{ value: 'expiring', label: '곧 삭제' },
		{ value: 'purged', label: '영구 삭제됨' }
	];

	// 파일 관리자와 같이 한 페이지 30개, 번호는 10페이지씩 묶는다
	const PAGE_SIZE = 30;
	const BLOCK_PAGES = 10;
	// 서버가 한 번에 돌려주는 최대 개수
	const LIST_LIMIT = 1000;

	// 파일은 같은 이름의 보관본을 묶어 한 줄이 된다(보관본은 최신이 앞)
	type Row = { folder: TrashFolder; versions?: undefined } | { versions: TrashEntry[]; folder?: undefined };

	let buckets = $state<string[]>([]);
	// 지금 위치는 주소의 ?bucket=&prefix= 에 남는다(뒤로가기, 링크 공유)
	// 주소의 버킷은 이 키가 쓸 수 있는지 목록과 맞춰 본 뒤에야 쓴다
	let bucket = $state('');
	let prefix = $state(page.url.searchParams.get('prefix') ?? '');
	let view = $state<View>('alive');
	let search = $state('');
	let query = $state('');
	let folders = $state<TrashFolder[]>([]);
	let entries = $state<TrashEntry[]>([]);
	let pageNumber = $state(1);
	let loading = $state(true);
	let failure = $state<string | null>(null);
	let openId = $state<string | null>(null);
	let busyId = $state<string | null>(null);
	let latest = 0;
	let usage = $state<BucketUsage[]>([]);
	// 영구 삭제를 확인하는 중: 고른 항목, 또는 버킷의 휴지통 전체
	let wiping = $state<'selected' | 'bucket' | null>(null);
	let typed = $state('');

	let selected = $state<string[]>([]);
	// 통째로 고른 폴더의 전체 경로
	let selectedFolders = $state<string[]>([]);
	// 폴더 복구를 확인하는 중
	let confirmFolder = $state<string | null>(null);
	let cancelButton = $state<HTMLButtonElement>();
	let lastTrigger: HTMLElement | null = null;
	// 여러 개를 처리하는 작업을 접수하는 중
	let bulk = $state(false);

	const viewLabel = $derived(views.find((v) => v.value === view)?.label ?? '');
	const status = $derived(view === 'alive' ? undefined : (view as Status));
	const selectable = $derived(auth.canWrite && (view === 'alive' || view === 'expiring'));
	// 검색할 때는 폴더를 나누지 않고 찾은 파일을 전체 경로로 보여 준다
	const searching = $derived(query !== '');

	const groups = $derived.by(() => {
		const byKey = new Map<string, TrashEntry[]>();
		for (const e of entries) byKey.set(e.key, [...(byKey.get(e.key) ?? []), e]);
		return [...byKey.values()]
			.map((g) => g.sort((a, b) => b.trashedAt.localeCompare(a.trashedAt)))
			.sort((a, b) => b[0]!.trashedAt.localeCompare(a[0]!.trashedAt));
	});
	let expanded = $state<string[]>([]);
	const rows = $derived<Row[]>([...folders.map((folder) => ({ folder })), ...groups.map((versions) => ({ versions }))]);
	const pageCount = $derived(Math.max(1, Math.ceil(rows.length / PAGE_SIZE)));
	const current = $derived(Math.min(pageNumber, pageCount));
	const blockFirst = $derived(Math.floor((current - 1) / BLOCK_PAGES) * BLOCK_PAGES + 1);
	const visible = $derived(rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE));

	const total = $derived(entries.length + folders.reduce((sum, f) => sum + f.count, 0));
	const summary = $derived.by(() => {
		if (loading && total === 0) return '불러오는 중입니다';
		if (total === 0) return '';
		const where = searching ? '검색 결과' : prefix ? '이 폴더' : '이 버킷';
		return `${where}의 ${viewLabel} 파일 ${total}개`;
	});

	const alive = (e: TrashEntry) => e.status === 'trashed' || e.status === 'expiring';
	// 한 줄을 고르면 그 파일의 가장 최근 보관본을 되돌린다
	const restorable = $derived(groups.map((g) => g[0]!).filter(alive));
	const chosenFiles = $derived(restorable.filter((e) => selected.includes(e.id)));
	const chosenFolders = $derived(folders.filter((f) => selectedFolders.includes(prefix + f.name)));
	const chosenCount = $derived(chosenFiles.length + chosenFolders.length);
	const everything = $derived(restorable.length + folders.length);
	const allChosen = $derived(everything > 0 && chosenCount === everything);
	const chosenLabel = $derived(
		[chosenFolders.length && `폴더 ${chosenFolders.length}개`, chosenFiles.length && `파일 ${chosenFiles.length}개`]
			.filter(Boolean)
			.join(', ')
	);

	const message = (err: unknown) => (err instanceof Error ? err.message : '알 수 없는 오류가 났습니다');

	async function load(silent = false) {
		if (!bucket) return;
		// 사용량은 곁들이는 정보라 실패해도 목록에는 영향을 주지 않는다
		api.trashUsage().then((next) => (usage = next)).catch(() => {});
		const mine = ++latest;
		if (!silent) loading = true;
		try {
			const next = searching
				? { folders: [], files: await api.trash({ bucket, prefix, status, q: query, limit: LIST_LIMIT }) }
				: await api.browseTrash(bucket, prefix, status);
			if (mine !== latest) return;
			folders = next.folders;
			entries = next.files;
			failure = null;
		} catch (err) {
			if (mine !== latest) return;
			// 보는 중에 운영자가 이 버킷의 권한을 뺐으면 쓸 수 있는 버킷으로 옮긴다
			if (err instanceof ApiError && err.status === 404 && (await moveIfLost())) return;
			failure = message(err);
		} finally {
			if (mine === latest) loading = false;
		}
	}

	async function moveIfLost() {
		const names = await api.buckets().catch(() => null);
		if (!names || names.includes(bucket)) return false;
		buckets = names;
		folders = [];
		entries = [];
		if (names[0]) go(names[0], '');
		else bucket = '';
		return true;
	}

	// 처음에 보여 줄 버킷. 주소에 있는 것을 쓸 수 없으면 휴지통에 파일이 있는 버킷을 고른다.
	async function start() {
		buckets = await api.buckets();
		const wanted = page.url.searchParams.get('bucket');
		if (wanted && buckets.includes(wanted)) {
			bucket = wanted;
			return;
		}
		const [recent] = await api.trash({ limit: 1 });
		const first = recent && buckets.includes(recent.bucket) ? recent.bucket : (buckets[0] ?? '');
		prefix = '';
		bucket = first;
		// 쓸 수 없는 버킷 이름이 주소에 남지 않게 바꿔 둔다
		if (wanted) goto(first ? `?${new URLSearchParams({ bucket: first })}` : '/', { replaceState: true, reset: false });
	}

	function go(nextBucket: string, nextPrefix: string) {
		bucket = nextBucket;
		prefix = nextPrefix;
		const params = new URLSearchParams({ bucket: nextBucket });
		if (nextPrefix) params.set('prefix', nextPrefix);
		goto(`?${params}`, { reset: false });
	}

	function clearSelection() {
		selected = [];
		selectedFolders = [];
		confirmFolder = null;
		wiping = null;
	}

	const toggled = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);

	function toggleAll() {
		if (allChosen) return clearSelection();
		selected = restorable.map((e) => e.id);
		selectedFolders = folders.map((f) => prefix + f.name);
	}

	async function submit(input: NewJob) {
		bulk = true;
		try {
			await jobs.start(input);
		} catch (err) {
			toasts.push({ tone: 'error', text: message(err) });
		} finally {
			bulk = false;
			clearSelection();
		}
	}

	// 보관본이 여러 개인 파일은 어느 것인지 사용자가 골라야 해서 선택 복구에서 뺀다
	function restoreChosen() {
		const several = new Set(groups.filter((g) => g.length > 1).map((g) => g[0]!.key));
		const files = chosenFiles.filter((e) => !several.has(e.key));
		const folderPaths = chosenFolders.map((f) => prefix + f.name);
		const skipped = chosenFiles.length - files.length;
		if (skipped) {
			toasts.push({ tone: 'warn', text: `보관본이 여러 개인 파일 ${skipped}개는 제외했습니다. 줄을 펼쳐 복구할 것을 골라 주세요.` });
		}
		if (files.length || folderPaths.length) return restoreMany(folderPaths, files);
	}

	// 폴더는 파일마다 가장 최근에 보관된 버전 하나만 되돌린다(서버가 고른다)
	function restoreMany(targetFolders: string[], files: TrashEntry[]) {
		confirmFolder = null;
		return submit({ kind: 'restore', bucket, prefixes: targetFolders, ids: files.map((e) => e.id), status });
	}

	function askWipe(what: 'selected' | 'bucket', trigger: HTMLElement) {
		lastTrigger = trigger;
		confirmFolder = null;
		typed = '';
		wiping = what;
	}

	function cancelWipe() {
		wiping = null;
		lastTrigger?.focus();
	}

	// 고른 파일은 보관본 전부, 고른 폴더는 그 아래 전부를 지운다
	function wipe() {
		const everything = wiping === 'bucket';
		const keys = new Set(chosenFiles.map((e) => e.key));
		const ids = entries.filter((e) => keys.has(e.key) && alive(e)).map((e) => e.id);
		const prefixes = chosenFolders.map((f) => prefix + f.name);
		wiping = null;
		return submit(everything ? { kind: 'purge', bucket, all: true } : { kind: 'purge', bucket, ids, prefixes });
	}

	// 복구도 서버의 Queue 에 맡긴다
	async function restore(entry: TrashEntry) {
		busyId = entry.id;
		try {
			await jobs.start(
				{ kind: 'restore', bucket: entry.bucket, ids: [entry.id] },
				`복구하는 중: ${entry.bucket}/${entry.key} (${shortId(fileIdOf(entry))}). 탭을 닫아도 계속됩니다.`
			);
		} catch (err) {
			toasts.push({ tone: 'error', text: message(err) });
		} finally {
			busyId = null;
		}
	}

	async function purge(entry: TrashEntry) {
		busyId = entry.id;
		try {
			await tasks.track('영구 삭제', `${entry.bucket}/${entry.key}`, () => api.purge(entry.id));
			toasts.push({ tone: 'ok', text: `영구 삭제했습니다: ${entry.bucket}/${entry.key} (${shortId(fileIdOf(entry))})` });
			await load(true);
		} catch (err) {
			toasts.push({ tone: 'error', text: message(err) });
		} finally {
			busyId = null;
		}
	}

	function cancelFolder() {
		confirmFolder = null;
		lastTrigger?.focus();
	}

	$effect(() => {
		const text = search.trim();
		const id = setTimeout(() => (query = text), 250);
		return () => clearTimeout(id);
	});

	// 브라우저의 뒤로가기와 앞으로가기, 다른 화면에서 온 링크를 따라간다
	$effect(() => {
		const params = page.url.searchParams;
		const urlBucket = params.get('bucket');
		const urlPrefix = params.get('prefix') ?? '';
		untrack(() => {
			if (urlBucket && urlBucket !== bucket && buckets.includes(urlBucket)) bucket = urlBucket;
			if (urlPrefix !== prefix) prefix = urlPrefix;
		});
	});

	$effect(() => {
		void [bucket, prefix, view, query];
		untrack(() => {
			// 위치나 조건이 바뀌면 보이지 않게 되는 항목이 있으므로 선택을 비운다
			clearSelection();
			pageNumber = 1;
			load();
		});
	});

	// 작업이 하나 끝날 때마다 목록을 새로 읽는다
	$effect(() => {
		if (jobs.finished) untrack(() => load(true));
	});

	$effect(() => {
		if (confirmFolder || wiping) cancelButton?.focus();
	});

	onMount(() => {
		start()
			.then(() => {
				if (!bucket) loading = false;
			})
			.catch((err) => {
				failure = message(err);
				loading = false;
			});
		const id = setInterval(() => {
			if (!document.hidden && !busyId && !bulk) load(true);
		}, 4000);
		return () => clearInterval(id);
	});
</script>

<svelte:head>
	<title>휴지통 | R2 휴지통</title>
</svelte:head>

<header class="head">
	<div>
		<h1>휴지통</h1>
		<p class="summary" aria-live="polite">{summary}</p>
		{#if !auth.canWrite}
			<p class="readonly">읽기 전용 키라서 조회와 미리보기만 됩니다. 복구는 운영자에게 요청해 주세요.</p>
		{/if}
	</div>
	<button class="btn btn-soft" type="button" onclick={() => load()} disabled={loading}>
		<ArrowsClockwise size={18} aria-hidden="true" />
		새로고침
	</button>
</header>

{#if buckets.length !== 1}
	<div class="bucket-pick">
		<label for="trash-bucket">버킷</label>
		<BucketPicker
			inputId="trash-bucket"
			multiple={false}
			{buckets}
			value={bucket ? [bucket] : []}
			loading={!bucket && !failure && buckets.length === 0}
			onchange={(chosen) => chosen[0] && chosen[0] !== bucket && go(chosen[0], '')}
		/>
	</div>
{/if}

<div class="tools">
	<label class="field search">
		<MagnifyingGlass size={18} aria-hidden="true" />
		<span class="sr-only">파일 경로 또는 보관본 ID 검색</span>
		<input type="search" placeholder={prefix ? '이 폴더 아래에서 경로, #ID 검색' : '파일 경로, #ID 검색'} bind:value={search} />
	</label>

	<div class="seg" role="group" aria-label="상태 필터">
		{#each views as item (item.value)}
			<button type="button" aria-pressed={view === item.value} onclick={() => (view = item.value)}>
				{item.label}
			</button>
		{/each}
	</div>
</div>

{#if bucket}
	<TrashUsage {usage} {bucket} />
{/if}

{#if bucket}
	<div class="where">
		<Breadcrumb {bucket} {prefix} onopen={(target) => go(bucket, target)} />
	</div>
{/if}

{#if failure}
	<EmptyState title="목록을 불러오지 못했습니다" text={failure}>
		{#snippet icon()}<Warning size={24} aria-hidden="true" />{/snippet}
		{#snippet actions()}
			<button class="btn btn-primary" type="button" onclick={() => load()}>다시 시도</button>
		{/snippet}
	</EmptyState>
{:else if loading && rows.length === 0}
	<div class="skeletons" aria-hidden="true">
		{#each [0, 1, 2, 3] as n (n)}
			<div class="skeleton" style="height: 4.25rem"></div>
		{/each}
	</div>
{:else if rows.length === 0}
	{#if searching}
		<EmptyState title="조건에 맞는 항목이 없습니다" text="검색어를 줄이거나 상태 필터를 바꿔 보세요.">
			{#snippet icon()}<MagnifyingGlass size={24} aria-hidden="true" />{/snippet}
			{#snippet actions()}
				<button class="btn btn-soft" type="button" onclick={() => (search = '')}>검색어 지우기</button>
			{/snippet}
		</EmptyState>
	{:else}
		<EmptyState
			title={view === 'alive' ? '휴지통이 비어 있습니다' : '해당하는 항목이 없습니다'}
			text={view === 'alive'
				? prefix
					? '위쪽 경로에서 다른 폴더로 이동해 보세요.'
					: '이 버킷에서 파일을 지우거나 덮어쓰면 여기에 쌓입니다. 다른 버킷은 위에서 고를 수 있습니다.'
				: `${viewLabel} 상태의 파일이 없습니다.`}
		>
			{#snippet icon()}<Recycle size={24} aria-hidden="true" />{/snippet}
		</EmptyState>
	{/if}
{:else}
	{#if selectable}
		<div class="bulk">
			<label class="pick-all">
				<input
					type="checkbox"
					checked={allChosen}
					indeterminate={chosenCount > 0 && !allChosen}
					disabled={bulk}
					onchange={toggleAll}
				/>
				<span>{chosenCount ? `${chosenLabel} 선택` : '모두 선택'}</span>
			</label>
			<div class="bulk-actions">
				<button
					class="btn btn-tonal"
					type="button"
					disabled={!chosenCount || bulk || !!busyId}
					onclick={restoreChosen}
				>
					<ArrowCounterClockwise size={18} weight="bold" aria-hidden="true" />
					{bulk ? '접수하는 중' : '선택 복구'}
				</button>
				{#if auth.admin}
					<button
						class="btn btn-soft"
						type="button"
						disabled={!chosenCount || bulk || !!busyId}
						onclick={(event) => askWipe('selected', event.currentTarget)}
					>
						<Trash size={18} aria-hidden="true" />
						선택 영구 삭제
					</button>
					<button class="btn btn-soft" type="button" disabled={bulk || !!busyId} onclick={(event) => askWipe('bucket', event.currentTarget)}>
						<Broom size={18} aria-hidden="true" />
						휴지통 비우기
					</button>
				{/if}
			</div>
		</div>
	{/if}
	{#if wiping}
		<div class="wipe" role="alertdialog" aria-label="영구 삭제 확인" tabindex="-1" onkeydown={(e) => e.key === 'Escape' && cancelWipe()}>
			{#if wiping === 'selected'}
				<p>{chosenLabel}를 영구 삭제할까요? 고른 파일의 <strong>모든 보관본</strong>이 지워지고 되돌릴 수 없습니다.</p>
				<div class="confirm-actions">
					<button bind:this={cancelButton} class="btn btn-soft" type="button" onclick={cancelWipe}>취소</button>
					<button class="btn btn-danger" type="button" onclick={wipe}>영구 삭제</button>
				</div>
			{:else}
				<p>
					<strong class="mono">{bucket}</strong> 버킷의 휴지통을 <strong>폴더 전체</strong> 비웁니다. 되돌릴 수 없습니다. 계속하려면 버킷 이름을
					입력하세요.
				</p>
				<label class="field">
					<span class="sr-only">버킷 이름 확인</span>
					<input class="mono" bind:value={typed} placeholder={bucket} autocomplete="off" spellcheck="false" />
				</label>
				<div class="confirm-actions">
					<button bind:this={cancelButton} class="btn btn-soft" type="button" onclick={cancelWipe}>취소</button>
					<button class="btn btn-danger" type="button" disabled={typed.trim() !== bucket} onclick={wipe}>비우기</button>
				</div>
			{/if}
		</div>
	{/if}
	{#if entries.length >= LIST_LIMIT || folders.length >= LIST_LIMIT}
		<p class="capped">{LIST_LIMIT}개까지만 보입니다. 폴더로 들어가거나 검색해서 좁혀 주세요.</p>
	{/if}
	<ul class="rows">
		{#each visible as row (row.folder ? `d:${row.folder.name}` : `f:${row.versions[0]!.key}`)}
			<li class:selectable class:grouped={(row.versions?.length ?? 0) > 1} animate:flip={{ duration: 220 }} transition:fade|local={{ duration: 160 }}>
				{#if row.folder}
					{@const path = prefix + row.folder.name}
					{#if selectable}
						<label class="pick">
							<span class="sr-only">선택 {path}</span>
							<input
								type="checkbox"
								checked={selectedFolders.includes(path)}
								disabled={bulk}
								onchange={() => (selectedFolders = toggled(selectedFolders, path))}
							/>
						</label>
					{/if}
					<div>
						<div class="folder-line">
							<button class="folder" type="button" aria-label="{row.folder.name} 폴더 열기" onclick={() => go(bucket, path)}>
								<FolderGlyph />
								<span class="mono folder-name"><strong>{row.folder.name.slice(0, -1)}</strong>/</span>
								<span class="folder-meta num">파일 {row.folder.count}개, {formatBytes(row.folder.size)}</span>
								<CaretRight size={18} aria-hidden="true" />
							</button>
							{#if selectable}
								<button
									class="btn btn-tonal"
									type="button"
									aria-label="{row.folder.name} 폴더 복구"
									disabled={bulk}
									onclick={(event) => {
										lastTrigger = event.currentTarget;
										confirmFolder = path;
									}}
								>
									<ArrowCounterClockwise size={18} weight="bold" aria-hidden="true" />
									폴더 복구
								</button>
							{/if}
						</div>
						{#if confirmFolder === path}
							<div
								class="confirm"
								role="alertdialog"
								aria-label="폴더 복구 확인"
								tabindex="-1"
								onkeydown={(e) => e.key === 'Escape' && cancelFolder()}
							>
								<p>
									<span class="mono">{path}</span> 아래 파일을 가장 최근에 보관된 버전으로 되돌립니다. 지금 같은 이름의 파일이 있으면
									휴지통에 보관한 뒤 바꿉니다.
								</p>
								<div class="confirm-actions">
									<button bind:this={cancelButton} class="btn btn-soft" type="button" onclick={cancelFolder}>취소</button>
									<button class="btn btn-primary" type="button" onclick={() => restoreMany([path], [])}>폴더 복구</button>
								</div>
							</div>
						{/if}
					</div>
				{:else}
					{@const newest = row.versions[0]!}
					{#if selectable}
						<label class="pick">
							<span class="sr-only">선택 {newest.key}</span>
							<input
								type="checkbox"
								checked={selected.includes(newest.id)}
								disabled={bulk || !alive(newest)}
								onchange={() => (selected = toggled(selected, newest.id))}
							/>
						</label>
					{/if}
					{#snippet entryRow(entry: TrashEntry, nested: boolean)}
						<TrashRow
							{entry}
							{nested}
							base={searching ? undefined : prefix}
							open={openId === entry.id}
							busy={busyId === entry.id || bulk || jobs.working(entry.bucket, entry.key)}
							ontoggle={() => (openId = openId === entry.id ? null : entry.id)}
							onrestore={() => restore(entry)}
							onpurge={() => purge(entry)}
						/>
					{/snippet}
					{#if row.versions.length === 1}
						{@render entryRow(newest, false)}
					{:else}
						<VersionGroup
							label={searching ? newest.key : newest.key.slice(prefix.length)}
							versions={row.versions}
							open={expanded.includes(newest.key)}
							ontoggle={() => (expanded = toggled(expanded, newest.key))}
						>
							{#each row.versions as entry (entry.id)}
								{@render entryRow(entry, true)}
							{/each}
						</VersionGroup>
					{/if}
				{/if}
			</li>
		{/each}
	</ul>

	{#if rows.length > PAGE_SIZE}
		<Pager
			first={blockFirst}
			count={Math.min(BLOCK_PAGES, pageCount - blockFirst + 1)}
			{current}
			pageSize={PAGE_SIZE}
			hasPrev={blockFirst > 1}
			hasNext={blockFirst + BLOCK_PAGES <= pageCount}
			onpage={(n) => (pageNumber = n)}
			onprev={() => (pageNumber = blockFirst - 1)}
			onnext={() => (pageNumber = blockFirst + BLOCK_PAGES)}
		/>
	{/if}
{/if}

<style>
	.bucket-pick {
		display: grid;
		gap: 0.4rem;
		max-width: 32rem;
		margin-bottom: 1rem;
	}

	.bucket-pick label {
		font-size: 0.8125rem;
		font-weight: 600;
	}

	.where {
		margin-bottom: 0.75rem;
	}

	li > div {
		min-width: 0;
	}

	.folder-line {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding-right: 1rem;
	}

	.folder {
		display: flex;
		flex: 1;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 0.8rem;
		min-width: 0;
		padding: 0.7rem 1rem;
		border: 0;
		border-radius: var(--radius-panel);
		background: transparent;
		color: var(--text);
		text-align: left;
		cursor: pointer;
		transition: background-color 160ms var(--ease);
	}

	.folder:hover {
		background: var(--surface-2);
	}

	.folder-name {
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.folder-meta {
		margin-left: auto;
		color: var(--text-2);
		font-size: 0.875rem;
	}

	.confirm {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		margin: 0.25rem 1rem 0.5rem;
		padding: 0.75rem 1rem;
		border-radius: var(--radius-control);
		background: var(--accent-soft);
		color: var(--accent-ink);
	}

	.confirm p {
		flex: 1 1 16rem;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.confirm-actions {
		display: flex;
		gap: 0.5rem;
	}

	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		justify-content: space-between;
		gap: 1rem;
		margin-bottom: 1.5rem;
	}

	.summary {
		min-height: 1.5rem;
		margin-top: 0.25rem;
		color: var(--text-2);
	}

	.readonly {
		color: var(--text-2);
		font-size: 0.8125rem;
	}

	.tools {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		margin-bottom: 1.25rem;
	}

	.search {
		flex: 1 1 16rem;
	}

	.seg {
		display: inline-flex;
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
		cursor: pointer;
		transition:
			background-color 160ms var(--ease),
			color 160ms var(--ease);
	}

	.seg button:hover {
		color: var(--text);
	}

	.seg button[aria-pressed='true'] {
		background: var(--surface);
		color: var(--text);
		box-shadow: var(--shadow);
	}

	@media (pointer: coarse) {
		.seg button {
			min-height: 2.5rem;
		}
	}

	.bulk {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		margin-bottom: 0.75rem;
		padding-left: 0.25rem;
	}

	.bulk-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}

	.wipe {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		margin-bottom: 0.75rem;
		padding: 0.85rem 1rem;
		border-radius: var(--radius-control);
		background: var(--danger-soft);
		color: var(--danger-ink);
	}

	.wipe p {
		flex: 1 1 100%;
		overflow-wrap: anywhere;
	}

	.wipe .field {
		flex: 1 1 14rem;
		background: var(--surface);
	}

	.wipe .confirm-actions {
		margin-left: auto;
	}

	.pick-all {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		min-height: 2.5rem;
		font-weight: 600;
		cursor: pointer;
	}

	input[type='checkbox'] {
		width: 1.15rem;
		height: 1.15rem;
		margin: 0;
		accent-color: var(--accent);
		cursor: pointer;
	}

	.pick {
		display: grid;
		place-items: center;
		min-width: 2rem;
		min-height: 2.75rem;
		cursor: pointer;
	}

	/* 펼쳐도 묶음의 체크박스는 파일 이름 줄 옆에 있어야 한다 */
	li.grouped > .pick {
		align-self: start;
		min-height: 4.25rem;
	}

	li.selectable {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		align-items: center;
		gap: 0.25rem;
	}

	.capped {
		margin-bottom: 0.75rem;
		color: var(--text-2);
		font-size: 0.8125rem;
	}

	.rows {
		--cols: minmax(0, 1fr) 6.5rem 11rem;
		display: grid;
		gap: 0.15rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.skeletons {
		display: grid;
		gap: 0.6rem;
	}

	@media (max-width: 599px) {
		.search {
			flex: 1 1 100%;
		}
	}

	@media (max-width: 719px) {
		.rows {
			gap: 0.75rem;
		}

		.seg {
			width: 100%;
			overflow-x: auto;
		}

		.seg button {
			flex: 1;
			white-space: nowrap;
		}
	}
</style>
