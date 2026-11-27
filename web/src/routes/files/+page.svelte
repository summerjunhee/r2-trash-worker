<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { flip } from 'svelte/animate';
	import { fade } from 'svelte/transition';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import CaretRight from 'phosphor-svelte/lib/CaretRight';
	import DownloadSimple from 'phosphor-svelte/lib/DownloadSimple';
	import FolderOpen from 'phosphor-svelte/lib/FolderOpen';
	import Trash from 'phosphor-svelte/lib/Trash';
	import Eye from 'phosphor-svelte/lib/Eye';
	import EyeSlash from 'phosphor-svelte/lib/EyeSlash';
	import UploadSimple from 'phosphor-svelte/lib/UploadSimple';
	import Warning from 'phosphor-svelte/lib/Warning';
	import { auth } from '../../lib/auth.svelte';
	import { api, type FileItem, type FolderItem } from '../../lib/api';
	import { clock } from '../../lib/clock.svelte';
	import BucketPicker from '../../lib/components/BucketPicker.svelte';
	import Breadcrumb from '../../lib/components/Breadcrumb.svelte';
	import EmptyState from '../../lib/components/EmptyState.svelte';
	import FileGlyph from '../../lib/components/FileGlyph.svelte';
	import FolderGlyph from '../../lib/components/FolderGlyph.svelte';
	import VersionId from '../../lib/components/VersionId.svelte';
	import Pager from '../../lib/components/Pager.svelte';
	import Viewer from '../../lib/components/Viewer.svelte';
	import { ago, formatBytes, shortId, splitPath } from '../../lib/format';
	import { toasts } from '../../lib/toast.svelte';
	import { uploads } from '../../lib/uploads.svelte';
	import { tasks } from '../../lib/tasks.svelte';
	import { jobs } from '../../lib/jobs.svelte';

	// 한 페이지에 폴더와 파일을 합쳐 이만큼만 보여 주고, 번호는 10페이지씩 묶어서(1~10, 11~20) 보여 준다.
	// 한 묶음은 한 번에 받아 와서 묶음 안에서는 번호로 바로 이동한다.
	const PAGE_SIZE = 30;
	const BLOCK_PAGES = 10;

	type Entry = { sort: string; folder?: FolderItem; file?: FileItem };

	const SAMPLES = [
		{ key: 'index.html', type: 'text/html', body: '<!doctype html>\n<title>홈</title>\n<h1>안녕하세요</h1>\n' },
		{ key: 'login/index.html', type: 'text/html', body: '<!doctype html>\n<title>로그인</title>\n<form></form>\n' },
		{ key: 'notes/회의록.txt', type: 'text/plain', body: '다음 주 배포 일정을 확인한다.\n담당자는 금요일까지 정리한다.\n' },
		{
			key: 'images/logo.svg',
			type: 'image/svg+xml',
			body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#0e7c86"/><circle cx="32" cy="32" r="12" fill="#e6f7f7"/></svg>'
		}
	];

	let buckets = $state<string[]>([]);
	let bucket = $state('');
	// 지금 보고 있는 폴더(끝이 /, 맨 위는 빈 문자열). 주소의 ?prefix= 와 항상 같다.
	let prefix = $state(page.url.searchParams.get('prefix') ?? '');
	// 이 묶음(최대 300개)의 폴더와 파일을 이름순으로 합친 것. 페이지는 여기서 30개씩 자른다.
	let entries = $state<Entry[]>([]);
	// 다음 묶음을 부를 토큰과, 지금 묶음에 오기까지 쓴 토큰들(이전 묶음으로 돌아갈 때 쓴다). 묶음 번호는 길이.
	let nextBlock = $state<string | null>(null);
	let blockTokens = $state<string[]>([]);
	// 지금 묶음 안에서 보고 있는 페이지(0부터)
	let pageIndex = $state(0);

	// ?protect=off 로 열면 보호 꺼짐 상태로 시작한다. 비교 화면을 바로 공유할 때 쓴다.
	let protect = $state(!auth.admin || page.url.searchParams.get('protect') !== 'off');
	let loading = $state(true);
	let failure = $state<string | null>(null);
	let dragging = $state(false);
	let working = $state(false);
	let confirmKey = $state<string | null>(null);
	// 화면에서 내용을 보고 있는 파일
	let viewing = $state<string | null>(null);
	// 삭제를 확인하는 중인 폴더. count 는 센 뒤에 채워진다.
	let doomed = $state<{ prefix: string; count: number | null; more: boolean } | null>(null);
	let cancelButton = $state<HTMLButtonElement>();
	let lastTrigger: HTMLElement | null = null;
	let latest = 0;
	let focusCrumb = false;
	// 이전 묶음으로 돌아갈 때는 그 묶음의 마지막 페이지에 내린다
	let landOnLast = false;

	const message = (err: unknown) => (err instanceof Error ? err.message : '알 수 없는 오류가 났습니다');
	const firstPage = $derived(blockTokens.length * BLOCK_PAGES + 1);
	const pageCount = $derived(Math.max(1, Math.ceil(entries.length / PAGE_SIZE)));
	const currentPage = $derived(firstPage + pageIndex);
	const visible = $derived(entries.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE));
	const folders = $derived(visible.flatMap((e) => (e.folder ? [e.folder] : [])));
	const files = $derived(visible.flatMap((e) => (e.file ? [e.file] : [])));
	const empty = $derived(!loading && !failure && entries.length === 0);
	const showPager = $derived(entries.length > PAGE_SIZE || blockTokens.length > 0 || nextBlock !== null);

	async function load(silent = false) {
		if (!bucket) return;
		const mine = ++latest;
		if (!silent) loading = true;
		try {
			const result = await api.listing(bucket, { prefix, cursor: blockTokens.at(-1), limit: PAGE_SIZE * BLOCK_PAGES });
			if (mine !== latest) return;
			// 폴더와 파일을 S3 의 정렬 순서(이름순)로 합친다
			entries = [
				...result.folders.map((folder): Entry => ({ sort: folder.prefix, folder })),
				...result.files.map((file): Entry => ({ sort: file.key, file }))
			].sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
			nextBlock = result.next;
			const last = Math.max(0, Math.ceil(entries.length / PAGE_SIZE) - 1);
			pageIndex = landOnLast ? last : Math.min(pageIndex, last);
			landOnLast = false;
			failure = null;
		} catch (err) {
			if (mine === latest) failure = message(err);
		} finally {
			if (mine === latest) {
				loading = false;
				// 폴더를 옮긴 뒤에는 눌렀던 버튼이 사라지므로 지금 위치(경로의 마지막)로 포커스를 옮긴다
				if (focusCrumb) {
					focusCrumb = false;
					queueMicrotask(() => document.getElementById('crumb-current')?.focus());
				}
			}
		}
	}

	// 주소에 지금 위치를 남긴다. 그래서 뒤로가기와 주소 공유가 그대로 동작한다.
	function syncUrl() {
		const query = new URLSearchParams();
		if (bucket) query.set('bucket', bucket);
		if (prefix) query.set('prefix', prefix);
		if (!protect) query.set('protect', 'off');
		goto(`?${query}`, { reset: false });
	}

	function openFolder(target: string) {
		prefix = target;
		blockTokens = [];
		pageIndex = 0;
		focusCrumb = true;
		syncUrl();
	}

	function pickBucket(name: string) {
		bucket = name;
		prefix = '';
		blockTokens = [];
		pageIndex = 0;
		syncUrl();
	}

	// 목록의 맨 위로 돌아온다(아래쪽 페이지 번호를 눌렀을 때)
	function toListTop() {
		queueMicrotask(() => document.querySelector('.where')?.scrollIntoView({ block: 'start' }));
	}

	function goPage(page: number) {
		pageIndex = page - firstPage;
		toListTop();
	}

	// 이전과 다음은 10페이지 묶음 단위로 넘어간다
	function nextBlockPage() {
		if (!nextBlock) return;
		blockTokens = [...blockTokens, nextBlock];
		pageIndex = 0;
		toListTop();
	}

	function prevBlockPage() {
		blockTokens = blockTokens.slice(0, -1);
		landOnLast = true;
		toListTop();
	}

	function upload(list: FileList | File[]) {
		for (const file of Array.from(list)) {
			// 지금 보고 있는 폴더에 올린다
			const key = prefix + file.name;
			uploads.add(bucket, key, file, protect, files.some((f) => f.key === key));
		}
	}

	async function fillSamples() {
		working = true;
		try {
			for (const sample of SAMPLES) {
				await api.upload(bucket, prefix + sample.key, new Blob([sample.body], { type: sample.type }), protect);
			}
			toasts.push({ tone: 'ok', text: '샘플 파일을 채웠습니다' });
			await load(true);
		} catch (err) {
			toasts.push({ tone: 'error', text: message(err) });
		} finally {
			working = false;
		}
	}

	// 지우는 중인 파일. 큰 파일은 오래 걸려서 그 파일의 버튼만 잠그고 나머지는 계속 쓸 수 있게 한다.
	let removing = $state<string[]>([]);

	async function remove(file: FileItem) {
		const from = bucket;
		const guarded = protect;
		const id = `${from}/${file.key}`;
		confirmKey = null;
		removing = [...removing, id];
		try {
			// 휴지통에 보관하며 지우는 일은 서버의 Queue 에 맡긴다. 큰 파일도 탭을 닫아도 끝난다.
			if (guarded) {
				await jobs.start(
					{ kind: 'delete', bucket: from, keys: [file.key] },
					`휴지통으로 옮기는 중: ${id} (${shortId(file.versionId)}). 탭을 닫아도 계속됩니다.`
				);
				return;
			}
			await tasks.track('삭제', id, () => api.remove(from, file.key, guarded));
			toasts.push({ tone: 'warn', text: `바로 삭제했습니다: ${file.key}. 복구할 수 없습니다.` });
		} catch (err) {
			toasts.push({ tone: 'error', text: message(err) });
		} finally {
			removing = removing.filter((x) => x !== id);
			await load(true);
		}
	}

	// 여러 개를 골라 받으려고 체크한 파일(키)과 폴더(경로)
	let pickedKeys = $state<string[]>([]);
	let pickedFolders = $state<string[]>([]);
	const pickedCount = $derived(pickedKeys.length + pickedFolders.length);
	const shownCount = $derived(files.length + folders.length);
	const allPicked = $derived(
		shownCount > 0 && files.every((f) => pickedKeys.includes(f.key)) && folders.every((f) => pickedFolders.includes(f.prefix))
	);
	const toggled = (list: string[], value: string) => (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);

	// 선택 삭제를 확인하는 중
	let confirmPicked = $state(false);
	const pickedLabel = $derived(
		[pickedFolders.length && `폴더 ${pickedFolders.length}개`, pickedKeys.length && `파일 ${pickedKeys.length}개`]
			.filter(Boolean)
			.join(', ')
	);

	function clearPicked() {
		pickedKeys = [];
		pickedFolders = [];
		confirmPicked = false;
	}

	// 고른 파일은 작업 하나로, 폴더는 폴더마다 작업 하나로 접수한다
	async function removePicked() {
		const from = bucket;
		const keys = [...pickedKeys];
		const folderList = [...pickedFolders];
		const label = pickedLabel;
		clearPicked();
		working = true;
		try {
			if (keys.length) await jobs.start({ kind: 'delete', bucket: from, keys }, '');
			for (const target of folderList) await jobs.start({ kind: 'folder-delete', bucket: from, prefix: target }, '');
			toasts.push({ tone: 'ok', text: `${label}를 휴지통으로 옮기는 중입니다. 탭을 닫아도 계속됩니다.` });
		} catch (err) {
			toasts.push({ tone: 'error', text: message(err) });
		} finally {
			working = false;
		}
	}

	function pickAll() {
		if (allPicked) return clearPicked();
		pickedKeys = files.map((f) => f.key);
		pickedFolders = folders.map((f) => f.prefix);
	}

	async function download(items: { keys?: string[]; prefixes?: string[] }) {
		try {
			const plan = await api.download(bucket, items);
			toasts.push({
				tone: 'ok',
				text: plan.zip
					? `파일 ${plan.files}개(${formatBytes(plan.bytes)})를 ZIP으로 받습니다. 진행 상황은 브라우저의 다운로드 목록에서 보세요.`
					: '내려받기를 시작했습니다. 진행 상황은 브라우저의 다운로드 목록에서 보세요.'
			});
		} catch (err) {
			toasts.push({ tone: 'error', text: message(err) });
		}
	}

	async function askFolder(folder: FolderItem, trigger: HTMLElement) {
		confirmKey = null;
		lastTrigger = trigger;
		doomed = { prefix: folder.prefix, count: null, more: false };
		try {
			const found = await api.countFolder(bucket, folder.prefix);
			if (doomed?.prefix === folder.prefix) doomed = { prefix: folder.prefix, ...found };
		} catch (err) {
			doomed = null;
			toasts.push({ tone: 'error', text: message(err) });
		}
	}

	async function removeFolder(target: string) {
		const from = bucket;
		const guarded = protect;
		const total = doomed && !doomed.more ? (doomed.count ?? undefined) : undefined;
		doomed = null;
		working = true;
		let deleted = 0;
		try {
			// 휴지통에 보관하며 지우는 일은 서버의 Queue 에 맡긴다
			if (guarded) {
				await jobs.start({ kind: 'folder-delete', bucket: from, prefix: target });
				return;
			}
			// 보호를 끈 데모용 삭제는 화면에서 이어 부른다
			await tasks.track('폴더 삭제', `${from}/${target}`, async (report) => {
				report(0, total);
				for (let more = true; more; ) {
					const result = await api.deleteFolder(from, target, guarded);
					deleted += result.deleted;
					report(deleted, total);
					// 실패한 객체는 목록 앞에 계속 남아서, 이어 부르면 끝나지 않는다
					if (result.failed) throw new Error(`${deleted}개를 지웠고 일부는 남아 있습니다. 다시 시도해 주세요.`);
					more = result.more;
				}
			});
			toasts.push({ tone: 'warn', text: `파일 ${deleted}개를 바로 삭제했습니다. 복구할 수 없습니다.` });
		} catch (err) {
			toasts.push({ tone: 'error', text: message(err) });
		} finally {
			working = false;
			await load(true);
		}
	}

	function cancelFolder() {
		doomed = null;
		lastTrigger?.focus();
	}

	function cancelConfirm() {
		confirmKey = null;
		lastTrigger?.focus();
	}

	function onDrop(event: DragEvent) {
		event.preventDefault();
		dragging = false;
		if (event.dataTransfer?.files.length) upload(event.dataTransfer.files);
	}

	onMount(async () => {
		try {
			buckets = await api.buckets();
			const wanted = page.url.searchParams.get('bucket');
			bucket = wanted && buckets.includes(wanted) ? wanted : (buckets[0] ?? '');
		} catch (err) {
			failure = message(err);
			loading = false;
		}
	});

	// 브라우저의 뒤로가기와 앞으로가기로 주소가 바뀌면 화면의 위치도 따라간다
	$effect(() => {
		const query = page.url.searchParams;
		const urlBucket = query.get('bucket');
		const urlPrefix = query.get('prefix') ?? '';
		untrack(() => {
			if (urlBucket && urlBucket !== bucket && buckets.includes(urlBucket)) {
				bucket = urlBucket;
				blockTokens = [];
				pageIndex = 0;
			}
			if (urlPrefix !== prefix) {
				prefix = urlPrefix;
				blockTokens = [];
				pageIndex = 0;
			}
		});
	});

	$effect(() => {
		void bucket;
		void prefix;
		void blockTokens.length;
		untrack(() => load());
	});

	// 업로드가 하나 끝날 때마다 목록을 새로 읽는다
	$effect(() => {
		if (uploads.finished) untrack(() => load(true));
	});

	$effect(() => {
		if (jobs.finished) untrack(() => load(true));
	});

	$effect(() => {
		if (confirmKey || confirmPicked || doomed?.count != null) cancelButton?.focus();
	});

	// 다른 폴더나 버킷으로 옮기면 확인 창은 닫고 선택은 비운다
	$effect(() => {
		void [bucket, prefix, pageIndex];
		doomed = null;
		untrack(clearPicked);
	});
</script>

<svelte:head>
	<title>파일 관리자 | R2 휴지통</title>
</svelte:head>

<header class="head">
	<h1>파일 관리자</h1>
	<p class="lead">
		{#if auth.admin}
			데모용 화면입니다. 파일을 지우거나 덮어쓰면 휴지통에 어떻게 쌓이는지 보여 줍니다.
		{:else if auth.canWrite}
			여기서 지우거나 덮어쓴 파일은 휴지통에 보관되어 다시 되돌릴 수 있습니다.
		{:else}
			읽기 전용 키라서 둘러보기와 내려받기만 됩니다.
		{/if}
	</p>
</header>

{#if buckets.length !== 1}
	<div class="bucket-pick">
		<label for="fm-bucket">버킷</label>
		<BucketPicker
			inputId="fm-bucket"
			multiple={false}
			{buckets}
			value={bucket ? [bucket] : []}
			loading={!bucket && !failure && buckets.length === 0}
			onchange={(chosen) => chosen[0] && chosen[0] !== bucket && pickBucket(chosen[0])}
		/>
	</div>
{/if}

{#if auth.admin}
<section class="guard panel" class:off={!protect}>
	<div class="guard-text">
		<h2>휴지통 보호 <span class="state">{protect ? '켜짐' : '꺼짐'}</span></h2>
		<p>
			{protect
				? '지우거나 덮어쓰기 전에 파일을 휴지통에 보관합니다.'
				: '꺼져 있어서 지우면 바로 사라집니다. 보호가 없을 때와 비교하는 데모용 설정입니다.'}
		</p>
	</div>
	<button
		class="switch"
		type="button"
		role="switch"
		aria-checked={protect}
		aria-label="휴지통 보호"
		onclick={() => {
			protect = !protect;
			syncUrl();
		}}
	>
		<span class="knob"></span>
	</button>
</section>
{/if}

{#if auth.canWrite}
<label
	class="drop"
	class:dragging
	ondragover={(e) => {
		e.preventDefault();
		dragging = true;
	}}
	ondragleave={() => (dragging = false)}
	ondrop={onDrop}
>
	<UploadSimple size={22} aria-hidden="true" />
	<span class="drop-text">
		<strong>파일을 끌어다 놓거나 눌러서 고르세요</strong>
		<small>
			{prefix ? `${prefix} 폴더에 올립니다.` : '버킷 맨 위에 올립니다.'} 같은 이름의 파일이 있으면 덮어씁니다.
		</small>
	</span>
	<input
		class="sr-only"
		type="file"
		multiple
		disabled={!bucket}
		onchange={(e) => {
			const input = e.currentTarget;
			if (input.files?.length) upload(input.files);
			input.value = '';
		}}
	/>
</label>
{/if}

{#if bucket}
	<div class="where">
		<Breadcrumb {bucket} {prefix} onopen={openFolder} />
		{#if !loading && !failure && entries.length > 0}
			<p class="count num" role="status">
				이 페이지에 폴더 {folders.length}개, 파일 {files.length}개
			</p>
		{/if}
	</div>
{/if}

{#if failure}
	<EmptyState title="파일 목록을 불러오지 못했습니다" text={failure}>
		{#snippet icon()}<Warning size={24} aria-hidden="true" />{/snippet}
		{#snippet actions()}
			<button class="btn btn-primary" type="button" onclick={() => load()}>다시 시도</button>
		{/snippet}
	</EmptyState>
{:else if loading && entries.length === 0}
	<div class="skeletons" aria-hidden="true">
		{#each [0, 1, 2] as n (n)}
			<div class="skeleton" style="height: 3.75rem"></div>
		{/each}
	</div>
{:else if empty}
	<EmptyState
		title={prefix ? '이 폴더는 비어 있습니다' : '이 버킷에는 파일이 없습니다'}
		text={prefix
			? '위쪽 경로에서 다른 폴더로 이동해 보세요.'
			: auth.admin
				? '샘플 파일을 채우고 지워 보면 휴지통의 동작을 바로 볼 수 있습니다.'
				: auth.canWrite
					? '위에서 파일을 올릴 수 있습니다.'
					: '다른 버킷을 골라 보세요.'}
	>
		{#snippet icon()}<FolderOpen size={24} aria-hidden="true" />{/snippet}
		{#snippet actions()}
			{#if auth.admin}
				<button class="btn btn-primary" type="button" disabled={working} onclick={fillSamples}>샘플 파일 채우기</button>
			{/if}
		{/snippet}
	</EmptyState>
{:else}
	<div class="bulk">
		<label class="pick-all">
			<input type="checkbox" checked={allPicked} indeterminate={pickedCount > 0 && !allPicked} onchange={pickAll} />
			<span>{pickedCount ? `${pickedCount}개 선택` : '모두 선택'}</span>
		</label>
		<div class="bulk-actions">
			<button class="btn btn-tonal" type="button" disabled={!pickedCount} onclick={() => download({ keys: pickedKeys, prefixes: pickedFolders })}>
				<DownloadSimple size={18} weight="bold" aria-hidden="true" />
				{pickedFolders.length || pickedKeys.length > 1 ? 'ZIP으로 내려받기' : '선택 내려받기'}
			</button>
			<!-- 보호를 끈 데모 설정에서는 되돌릴 수 없어서 여러 개를 한꺼번에 지우지 않는다 -->
			{#if auth.canWrite && protect}
				<button class="btn btn-soft" type="button" disabled={!pickedCount || working} onclick={() => (confirmPicked = true)}>
					<Trash size={18} aria-hidden="true" />
					선택 삭제
				</button>
			{/if}
		</div>
	</div>

	{#if confirmPicked && pickedCount}
		<div class="confirm picked-confirm" role="alertdialog" aria-label="선택 삭제 확인" tabindex="-1" onkeydown={(e) => e.key === 'Escape' && (confirmPicked = false)}>
			<p>{pickedLabel}를 휴지통으로 옮길까요?{pickedFolders.length ? ' 폴더는 하위 파일까지 모두 옮깁니다.' : ''}</p>
			<div class="confirm-actions">
				<button bind:this={cancelButton} class="btn btn-soft" type="button" onclick={() => (confirmPicked = false)}>취소</button>
				<button class="btn btn-danger" type="button" disabled={working} onclick={removePicked}>삭제</button>
			</div>
		</div>
	{/if}

	<ul class="rows" aria-busy={loading}>
		{#each folders as folder (folder.prefix)}
			<li animate:flip={{ duration: 220 }} transition:fade|local={{ duration: 160 }}>
				<div class="folder-line">
					<label class="pick">
						<span class="sr-only">선택 {folder.name}/</span>
						<input type="checkbox" checked={pickedFolders.includes(folder.prefix)} onchange={() => (pickedFolders = toggled(pickedFolders, folder.prefix))} />
					</label>
					<button class="row folder" type="button" aria-label="{folder.name} 폴더 열기" onclick={() => openFolder(folder.prefix)}>
						<span class="who">
							<FolderGlyph />
							<span class="mono"><strong>{folder.name}</strong>/</span>
						</span>
						<CaretRight size={18} aria-hidden="true" />
					</button>
					<button
						class="btn btn-quiet btn-icon"
						type="button"
						aria-label="{folder.name} 폴더 ZIP으로 내려받기"
						title="ZIP으로 내려받기"
						onclick={() => download({ prefixes: [folder.prefix] })}
					>
						<DownloadSimple size={18} aria-hidden="true" />
					</button>
					{#if auth.canWrite}
						<button
							class="btn btn-danger-quiet btn-icon"
							type="button"
							aria-label="{folder.name} 폴더 삭제"
							title="폴더 삭제"
							disabled={working}
							onclick={(event) => askFolder(folder, event.currentTarget)}
						>
							<Trash size={18} aria-hidden="true" />
						</button>
					{/if}
				</div>
				{#if doomed?.prefix === folder.prefix}
					<div
						class="confirm folder-confirm"
						role="alertdialog"
						aria-label="폴더 삭제 확인"
						tabindex="-1"
						onkeydown={(e) => e.key === 'Escape' && cancelFolder()}
					>
						{#if doomed.count === null}
							<p role="status">파일 수를 세는 중입니다.</p>
						{:else}
							<p>
								<span class="mono">{doomed.prefix}</span> 아래 파일 {doomed.count}개{doomed.more ? ' 이상' : ''}를 하위 폴더까지 모두
								{protect ? '휴지통으로 옮길까요?' : '바로 삭제할까요? 보호가 꺼져 있어 복구할 수 없습니다.'}
							</p>
							<div class="confirm-actions">
								<button bind:this={cancelButton} class="btn btn-soft" type="button" onclick={cancelFolder}>취소</button>
								<button class="btn btn-danger" type="button" disabled={working} onclick={() => removeFolder(folder.prefix)}>
									폴더 삭제
								</button>
							</div>
						{/if}
					</div>
				{/if}
			</li>
		{/each}
		{#each files as file (file.key)}
			<li animate:flip={{ duration: 220 }} transition:fade|local={{ duration: 160 }}>
				<div class="file-line">
				<label class="pick">
					<span class="sr-only">선택 {splitPath(file.key).name}</span>
					<input type="checkbox" checked={pickedKeys.includes(file.key)} onchange={() => (pickedKeys = toggled(pickedKeys, file.key))} />
				</label>
				<div class="row">
					<div class="who">
						<FileGlyph name={splitPath(file.key).name} />
						<span class="mono"><strong>{splitPath(file.key).name}</strong></span>
						<VersionId id={file.versionId} />
					</div>
					<div class="metas">
						<span class="meta num">{formatBytes(file.size)}</span>
						<span class="meta">{ago(file.uploaded, clock.now)}</span>
					</div>
					<div class="actions">
						<button
							class="btn btn-quiet btn-icon"
							type="button"
							aria-expanded={viewing === file.key}
							aria-label="{file.key} {viewing === file.key ? '닫기' : '내용 보기'}"
							title={viewing === file.key ? '닫기' : '내용 보기'}
							onclick={() => (viewing = viewing === file.key ? null : file.key)}
						>
							{#if viewing === file.key}<EyeSlash size={18} aria-hidden="true" />{:else}<Eye size={18} aria-hidden="true" />{/if}
						</button>
						<button
							class="btn btn-quiet btn-icon"
							type="button"
							aria-label="{file.key} 내려받기"
							title="내려받기"
							onclick={() => download({ keys: [file.key] })}
						>
							<DownloadSimple size={18} aria-hidden="true" />
						</button>
						{#if auth.canWrite}
							<button
								class="btn btn-danger-quiet btn-icon"
								type="button"
								aria-label="{file.key} 삭제"
								title="삭제"
								disabled={working || removing.includes(`${bucket}/${file.key}`) || jobs.working(bucket, file.key)}
								onclick={(event) => {
									lastTrigger = event.currentTarget;
									confirmKey = file.key;
								}}
							>
								<Trash size={18} aria-hidden="true" />
							</button>
						{/if}
					</div>
					{#if viewing === file.key}
						<div class="shown">
							<!-- 덮어쓰면 다시 읽는다 -->
							{#key file.uploaded}
								<Viewer name={splitPath(file.key).name} size={file.size} load={() => api.fileBlob(bucket, file.key)} />
							{/key}
						</div>
					{/if}
					{#if confirmKey === file.key}
						<div
							class="confirm"
							role="alertdialog"
							aria-label="삭제 확인"
							tabindex="-1"
							onkeydown={(e) => e.key === 'Escape' && cancelConfirm()}
						>
							<p>{protect ? '이 파일을 휴지통으로 옮길까요?' : '보호가 꺼져 있어 복구할 수 없습니다. 정말 삭제할까요?'}</p>
							<div class="confirm-actions">
								<button bind:this={cancelButton} class="btn btn-soft" type="button" onclick={cancelConfirm}>취소</button>
								<button class="btn btn-danger" type="button" disabled={working} onclick={() => remove(file)}>삭제</button>
							</div>
						</div>
					{/if}
				</div>
			</div>
			</li>
		{/each}
	</ul>

	{#if showPager}
		<Pager
			first={firstPage}
			count={pageCount}
			current={currentPage}
			pageSize={PAGE_SIZE}
			hasPrev={blockTokens.length > 0}
			hasNext={nextBlock !== null}
			busy={loading}
			onpage={goPage}
			onprev={prevBlockPage}
			onnext={nextBlockPage}
		/>
	{/if}

	{#if auth.admin}
		<div class="foot">
			<button class="btn btn-soft" type="button" disabled={working} onclick={fillSamples}>샘플 파일 채우기</button>
		</div>
	{/if}
{/if}

<style>
	.bulk-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}

	.picked-confirm {
		margin-bottom: 0.75rem;
	}

	.head {
		margin-bottom: 1.25rem;
	}

	.lead {
		margin-top: 0.25rem;
		color: var(--text-2);
		text-wrap: pretty;
	}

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

	.guard {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1.25rem;
		margin-bottom: 0.75rem;
		padding: 1rem 1.15rem;
	}

	.guard.off {
		background: var(--warn-soft);
		color: var(--warn-ink);
	}

	.guard h2 {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		font-size: 1rem;
		font-weight: 650;
	}

	.guard p {
		margin-top: 0.15rem;
		color: var(--text-2);
		text-wrap: pretty;
	}

	.guard.off p {
		color: var(--warn-ink);
	}

	.state {
		padding: 0.05rem 0.6rem;
		border-radius: var(--radius-pill);
		background: var(--accent-soft);
		color: var(--accent-ink);
		font-size: 0.75rem;
	}

	.guard.off .state {
		background: var(--surface);
		color: var(--warn-ink);
	}

	.switch {
		position: relative;
		flex: none;
		width: 3.1rem;
		height: 1.8rem;
		padding: 0;
		border: 0;
		border-radius: var(--radius-pill);
		background: var(--accent);
		cursor: pointer;
		transition: background-color 160ms var(--ease);
	}

	.switch[aria-checked='false'] {
		background: var(--text-3);
	}

	.knob {
		position: absolute;
		top: 0.2rem;
		left: 0.2rem;
		width: 1.4rem;
		height: 1.4rem;
		border-radius: var(--radius-pill);
		background: var(--on-accent);
		transition: transform 200ms var(--ease);
	}

	.switch[aria-checked='true'] .knob {
		transform: translateX(1.3rem);
	}

	.drop {
		display: flex;
		align-items: center;
		gap: 0.9rem;
		margin-bottom: 1.25rem;
		padding: 1rem 1.15rem;
		border-radius: var(--radius-panel);
		background: var(--surface-2);
		color: var(--text-2);
		cursor: pointer;
		transition: background-color 160ms var(--ease);
	}

	.drop:hover,
	.drop.dragging {
		background: var(--accent-soft);
		color: var(--accent-ink);
	}

	.drop:focus-within {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}

	.drop-text {
		display: grid;
	}

	.drop-text strong {
		color: var(--text);
		font-weight: 600;
	}

	.drop-text small {
		color: var(--text-2);
		font-size: 0.8125rem;
	}

	.folder-line {
		display: flex;
		align-items: center;
		gap: 0.25rem;
	}

	.folder-line .folder {
		flex: 1;
		min-width: 0;
	}

	/* 파일 행의 삭제 버튼과 오른쪽 끝을 맞춘다 */
	.folder-line > .btn {
		margin-right: 1rem;
	}

	.folder-confirm {
		margin: 0 1rem 0.5rem;
	}

	.bulk {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		margin: 0.5rem 0 0.5rem 0.25rem;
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
		flex: none;
		place-items: center;
		min-width: 2rem;
		min-height: 3.75rem;
		cursor: pointer;
	}

	/* 내용 보기가 열려도 체크박스는 파일 이름 줄 옆에 둔다 */
	.file-line {
		display: flex;
		align-items: flex-start;
		gap: 0.25rem;
	}

	.file-line > .row {
		flex: 1;
		min-width: 0;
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
		grid-template-columns: minmax(0, 1fr) 5rem 6.5rem auto;
		align-items: center;
		gap: 0.5rem 1rem;
		padding: 0.65rem 1rem;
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

	/* 파일 줄의 이름 옆에는 보관본 버튼이 붙는다 */
	.row:not(.folder) .who {
		flex-wrap: wrap;
	}

	.metas {
		display: contents;
	}

	.shown {
		grid-column: 1 / -1;
		min-width: 0;
	}

	.meta {
		color: var(--text-2);
		font-size: 0.875rem;
	}

	.actions {
		display: flex;
		gap: 0.25rem;
	}

	.confirm {
		grid-column: 1 / -1;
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

	.foot {
		display: flex;
		justify-content: flex-end;
		margin-top: 1rem;
	}

	.skeletons {
		display: grid;
		gap: 0.6rem;
	}

	@media (max-width: 719px) {
		.guard {
			align-items: flex-start;
		}

		.row {
			grid-template-columns: minmax(0, 1fr) auto;
			padding: 0.85rem;
			background: var(--surface);
			box-shadow: var(--shadow);
		}

		.rows {
			gap: 0.75rem;
		}

		.who {
			grid-column: 1 / -1;
		}

		.metas {
			display: flex;
			flex-wrap: wrap;
			grid-column: 1;
			grid-row: 2;
			gap: 0.2rem 1rem;
		}

		.actions {
			grid-column: 2;
			grid-row: 2;
			justify-self: end;
		}
	}

	.where {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.25rem 1rem;
		margin-bottom: 0.6rem;
		scroll-margin-top: 5rem;
	}

	.count {
		margin: 0;
		color: var(--text-3);
		font-size: 0.8125rem;
	}

	/* 폴더 행은 행 전체가 누르는 버튼이다 */
	button.row.folder {
		grid-template-columns: minmax(0, 1fr) auto;
		width: 100%;
		border: 0;
		background: transparent;
		color: var(--text);
		text-align: left;
		cursor: pointer;
	}

	button.row.folder :global(svg:last-child) {
		color: var(--text-3);
		transition: transform 160ms var(--ease);
	}

	button.row.folder:hover :global(svg:last-child) {
		color: var(--accent-ink);
		transform: translateX(2px);
	}

	@media (max-width: 719px) {
		button.row.folder {
			background: var(--surface);
		}

		button.row.folder .who {
			grid-column: 1;
		}

		.where {
			align-items: flex-start;
		}
	}
</style>
