<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { formatBytes, kindOf } from '../format';
	import { readDeck } from '../office/pptx';
	import { readWorkbook } from '../office/xlsx';
	import CopyButton from './CopyButton.svelte';
	import SheetPreview from './SheetPreview.svelte';
	import SlidePreview from './SlidePreview.svelte';

	// 파일을 내려받지 않고 화면에서 본다. HTML 도 실행하지 않고 항상 소스 글자로만 보여 준다.
	let {
		name,
		size,
		contentType = null,
		load
	}: { name: string; size: number; contentType?: string | null; load: () => Promise<Blob> } = $props();

	const SHOWN_TEXT = 200 * 1024;
	const MAX_TEXT = 5 * 1024 * 1024;
	const MAX_IMAGE = 20 * 1024 * 1024;
	const MAX_OFFICE = 20 * 1024 * 1024;

	const kind = $derived(kindOf(name, contentType));
	const textual = $derived(kind === 'text' || kind === 'code');
	// 새 형식(xlsx, pptx)만 읽는다. 옛 xls, ppt 는 구조가 달라 지원하지 않는다.
	const office = $derived(/\.(xlsx|xlsm)$/i.test(name) ? 'sheet' : /\.pptx$/i.test(name) ? 'slides' : null);
	const tooBig = $derived(size > (office ? MAX_OFFICE : kind === 'image' ? MAX_IMAGE : MAX_TEXT));

	let imageUrl = '';

	async function readText() {
		const blob = await load();
		return { text: await blob.slice(0, SHOWN_TEXT).text(), cut: blob.size > SHOWN_TEXT };
	}

	// 이미지는 인증 헤더가 필요해서 받은 뒤 객체 주소로 보여 준다. SVG 도 <img> 안에서는 스크립트가 돌지 않는다.
	async function readImage() {
		const blob = await load();
		const type = /\.svg$/i.test(name) ? 'image/svg+xml' : blob.type;
		imageUrl = URL.createObjectURL(new Blob([blob], { type }));
		return imageUrl;
	}

	// 열 때 한 번만 읽는다. 템플릿에서 바로 부르면 목록이 자동으로 새로 고쳐질 때마다
	// 다시 내려받으면서 화면이 깜빡인다. 내용이 바뀐 파일은 부르는 쪽이 새로 만든다.
	const source = untrack(() => (textual && !tooBig ? readText() : null));
	const picture = untrack(() => (kind === 'image' && !tooBig ? readImage() : null));
	const book = untrack(() => (office === 'sheet' && !tooBig ? load().then(readWorkbook) : null));
	const deck = untrack(() => (office === 'slides' && !tooBig ? load().then(readDeck) : null));

	onDestroy(() => {
		if (imageUrl) URL.revokeObjectURL(imageUrl);
	});
</script>

<div class="viewer">
	{#if kind === 'other' && !office}
		<p>이 형식은 화면에서 볼 수 없습니다. 내려받거나 복구해서 확인해 주세요.</p>
	{:else if tooBig}
		<p>파일이 커서({formatBytes(size)}) 화면에서 열지 않습니다.</p>
	{:else if office === 'sheet'}
		{#await book}
			<div class="skeleton" style="height: 6rem"></div>
		{:then sheets}
			{#if sheets}<SheetPreview {sheets} />{/if}
		{:catch}
			<p>엑셀 파일을 읽지 못했습니다. 암호가 걸렸거나 손상된 파일일 수 있습니다.</p>
		{/await}
	{:else if office === 'slides'}
		{#await deck}
			<div class="skeleton" style="height: 6rem"></div>
		{:then read}
			{#if read}<SlidePreview deck={read} />{/if}
		{:catch}
			<p>PPT 파일을 읽지 못했습니다. 암호가 걸렸거나 손상된 파일일 수 있습니다.</p>
		{/await}
	{:else if textual}
		{#await source}
			<div class="skeleton" style="height: 6rem"></div>
		{:then read}
			{#if read}
				<div class="bar">
					<span>{read.cut ? `앞부분 ${formatBytes(SHOWN_TEXT)}만 표시합니다` : formatBytes(size)}</span>
					<CopyButton text={read.text} label="{name} 내용 복사" done="내용을 복사했습니다" />
				</div>
				<pre class="mono">{read.text || '(빈 파일)'}</pre>
			{/if}
		{:catch}
			<p>파일을 불러오지 못했습니다.</p>
		{/await}
	{:else}
		{#await picture}
			<div class="skeleton" style="height: 6rem"></div>
		{:then url}
			<img src={url} alt="{name} 미리보기" />
		{:catch}
			<p>이미지를 불러오지 못했습니다.</p>
		{/await}
	{/if}
</div>

<style>
	.viewer {
		min-width: 0;
		overflow: hidden;
		border-radius: var(--radius-control);
		background: var(--surface-2);
	}

	p {
		padding: 1rem;
		color: var(--text-2);
	}

	img {
		display: block;
		max-width: 100%;
		max-height: 28rem;
		margin-inline: auto;
		padding: 0.75rem;
	}

	.bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0.4rem 0.5rem 0 1rem;
		color: var(--text-2);
		font-size: 0.8125rem;
	}

	pre {
		max-height: 24rem;
		margin: 0;
		padding: 0.6rem 1rem 0.9rem;
		overflow: auto;
		color: var(--text);
		line-height: 1.6;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
</style>
