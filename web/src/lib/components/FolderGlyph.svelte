<script lang="ts">
	import Folder from 'phosphor-svelte/lib/Folder';
</script>

<!-- 폴더는 눌러서 들어가는 것이라 청록 계열로 파일과 구분한다 -->
<span class="glyph" aria-hidden="true"><Folder size={20} weight="fill" aria-hidden="true" /></span>

<style>
	.glyph {
		display: grid;
		flex: none;
		place-items: center;
		width: 2.5rem;
		height: 2.5rem;
		border-radius: var(--radius-control);
		background: var(--accent-soft);
		color: var(--accent-ink);
	}
</style>
