<script lang="ts">
	import ShieldCheck from 'phosphor-svelte/lib/ShieldCheck';
</script>

<aside class="note">
	<ShieldCheck size={18} aria-hidden="true" />
	<p>
		휴지통은 이 서비스를 거치는 삭제와 덮어쓰기만 보관합니다.
	</p>
</aside>

<style>
	.note {
		display: flex;
		gap: 0.65rem;
		padding: 0.85rem 0.95rem;
		border-radius: var(--radius-control);
		background: var(--surface-2);
		color: var(--text-2);
		font-size: 0.8125rem;
		line-height: 1.55;
	}

	.note :global(svg) {
		flex: none;
		margin-top: 0.1rem;
		color: var(--accent-ink);
	}
</style>
