<script lang="ts">
	import type { BucketUsage } from '../api';
	import { formatBytes } from '../format';

	// 지금 보는 버킷의 휴지통이 차지하는 양
	let { usage, bucket }: { usage: BucketUsage[]; bucket: string } = $props();

	const current = $derived(usage.find((u) => u.bucket === bucket) ?? { count: 0, size: 0 });
</script>

<section class="usage panel" aria-label="휴지통 사용량">
	<dl>
		<dt>이 버킷의 휴지통</dt>
		<dd class="num"><strong>{formatBytes(current.size)}</strong> 파일 {current.count}개</dd>
	</dl>
</section>

<style>
	.usage {
		margin-bottom: 1rem;
		padding: 0.85rem 1.1rem;
	}

	dl {
		margin: 0;
	}

	dt {
		color: var(--text-2);
		font-size: 0.75rem;
		font-weight: 600;
	}

	dd {
		margin: 0.15rem 0 0;
		color: var(--text-2);
		font-size: 0.875rem;
	}

	dd strong {
		margin-right: 0.4rem;
		color: var(--text);
		font-size: 1.125rem;
		font-weight: 700;
	}
</style>
