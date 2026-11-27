<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { MAX_SLIDES, type Deck } from '../office/pptx';

	let { deck }: { deck: Deck } = $props();

	const cover = untrack(() => (deck.thumbnail ? URL.createObjectURL(deck.thumbnail) : ''));
	onDestroy(() => {
		if (cover) URL.revokeObjectURL(cover);
	});
</script>

<div class="deck">
	<p class="note">
		슬라이드 {deck.total}장의 글자만 보여 줍니다. 배치와 그림은 보이지 않습니다.
		{#if deck.total > MAX_SLIDES}앞의 {MAX_SLIDES}장만 표시합니다.{/if}
	</p>

	{#if cover}
		<figure>
			<img src={cover} alt="파일에 저장된 첫 장 미리보기" />
			<figcaption>파일에 저장된 미리보기 그림</figcaption>
		</figure>
	{/if}

	<ol>
		{#each deck.slides as lines, index (index)}
			<li>
				<span class="number num">{index + 1}</span>
				<div>
					{#each lines as line, at (at)}
						<p class:title={at === 0}>{line}</p>
					{:else}
						<p class="note">글자가 없는 슬라이드입니다.</p>
					{/each}
				</div>
			</li>
		{/each}
	</ol>
</div>

<style>
	.deck {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.6rem;
		max-height: 28rem;
		padding: 0.75rem;
		overflow-y: auto;
	}

	.note,
	figcaption {
		color: var(--text-2);
		font-size: 0.8125rem;
	}

	figure {
		display: grid;
		justify-items: start;
		gap: 0.3rem;
		margin: 0;
	}

	img {
		max-width: min(100%, 18rem);
		border-radius: var(--radius-control);
	}

	ol {
		display: grid;
		gap: 0.4rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: flex;
		gap: 0.75rem;
		padding: 0.7rem 0.9rem;
		border-radius: var(--radius-control);
		background: var(--surface);
	}

	li div {
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.number {
		flex: none;
		min-width: 1.5rem;
		color: var(--text-3);
		font-weight: 600;
	}

	.title {
		font-weight: 600;
	}
</style>
