// S3 API 를 흉내 내는 시험용 서버. 서명은 검사하지 않는다(R2 의 서명 검증은 실제 R2 에서만 확인된다).
// 사용: node scripts/mock-s3.mjs [포트=9100]
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 9100);
// MOCK_BUCKET_NAMES=a,b,c 로 버킷을 더 만들 수 있다(많은 버킷 화면 시험용)
const extraNames = (process.env.MOCK_BUCKET_NAMES ?? '').split(',').filter(Boolean);
const buckets = new Map(['files', 'parkjunhee', 'r2-trash-bin', ...extraNames].map((name) => [name, new Map()]));
const requests = [];
// 시험용 끼어들기: 다음 조건부 쓰기 직전에 다른 사람이 먼저 쓴 것처럼 만든다
const intruders = new Set();
const intrude = (store, bucketName, key) => {
	if (!intruders.delete(`${bucketName}/${key}`)) return;
	const data = Buffer.from('intruder');
	store.set(key, { body: data, etag: md5(data), contentType: 'text/plain', meta: {}, modified: new Date() });
};
const blocked = (current, match, noneMatch) =>
	(match && current?.etag !== match.replaceAll('"', '')) || (noneMatch === '*' && !!current);
const uploads = new Map(); // uploadId -> { bucket, key, parts: Map(number -> Buffer) }

const md5 = (buf) => createHash('md5').update(buf).digest('hex');
const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const xml = (res, status, body) => {
	res.writeHead(status, { 'content-type': 'application/xml' });
	res.end(`<?xml version="1.0" encoding="UTF-8"?>${body}`);
};
const error = (res, status, code) => xml(res, status, `<Error><Code>${code}</Code></Error>`);

const body = (req) =>
	new Promise((resolve) => {
		const chunks = [];
		req.on('data', (c) => chunks.push(c));
		req.on('end', () => resolve(Buffer.concat(chunks)));
	});

function objectHeaders(obj) {
	const headers = {
		'content-length': obj.body.length,
		etag: `"${obj.etag}"`,
		'content-type': obj.contentType ?? 'application/octet-stream',
		'last-modified': obj.modified.toUTCString()
	};
	for (const [k, v] of Object.entries(obj.meta)) headers[`x-amz-meta-${k}`] = v;
	return headers;
}

createServer(async (req, res) => {
	const url = new URL(req.url, `http://${req.headers.host}`);
	const [bucketName, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
	const key = rest.join('/');

	// 시험용 관리 주소
	if (bucketName === '__admin') {
		const [, name, ...k] = [bucketName, ...rest];
		if (name === 'requests') return res.end(JSON.stringify(requests));
		const store = buckets.get(k[0]);
		const objKey = k.slice(1).join('/');
		if (name === 'count') {
			const prefix = url.pathname.split(`/__admin/count/${k[0]}/`)[1] ?? '';
			return res.end(JSON.stringify({ count: [...store.keys()].filter((key) => key.startsWith(prefix)).length }));
		}
		if (name === 'intrude') {
			intruders.add(k.join('/'));
			return res.end('ok');
		}
		if (name === 'objects' && req.method === 'GET') {
			return res.end(JSON.stringify([...(store?.entries() ?? [])].map(([key, o]) => ({ key, size: o.body.length }))));
		}
		if (name === 'objects' && req.method === 'DELETE') {
			store?.delete(objKey);
			return res.end('ok');
		}
		if (name === 'objects' && req.method === 'PUT') {
			const data = await body(req);
			store?.set(objKey, { body: data, etag: md5(data), contentType: 'text/plain', meta: {}, modified: new Date(Date.now() - 2 * 86400000) });
			return res.end('ok');
		}
		return error(res, 404, 'NoAdmin');
	}

	requests.push(`${req.method} ${url.pathname}${req.headers['x-amz-copy-source'] ? ' [copy]' : ''}`);

	if (!bucketName) {
		const names = [...buckets.keys()].map((n) => `<Bucket><Name>${n}</Name><CreationDate>2026-01-01T00:00:00.000Z</CreationDate></Bucket>`).join('');
		return xml(res, 200, `<ListAllMyBucketsResult><Buckets>${names}</Buckets></ListAllMyBucketsResult>`);
	}

	const store = buckets.get(bucketName);
	if (!store) return error(res, 404, 'NoSuchBucket');

	if (!key) {
		if (req.method === 'HEAD') {
			res.writeHead(200);
			return res.end();
		}
		if (url.searchParams.has('location')) return xml(res, 200, '<LocationConstraint>auto</LocationConstraint>');
		const prefix = url.searchParams.get('prefix') ?? '';
		const delimiter = url.searchParams.get('delimiter') ?? '';
		const max = Number(url.searchParams.get('max-keys') ?? 1000);
		// 실제 S3 처럼 이어받기 토큰은 마지막으로 준 이름이다(중간에 지워도 건너뛰지 않는다)
		const token = url.searchParams.get('continuation-token');
		const after = token ? Buffer.from(token, 'base64url').toString() : '';
		// 폴더와 파일을 합쳐 이름순으로 센다(S3 도 최대 개수에 공통 접두어를 함께 센다)
		const found = new Map();
		for (const [k, o] of store.entries()) {
			if (!k.startsWith(prefix)) continue;
			const rest = k.slice(prefix.length);
			const cut = delimiter ? rest.indexOf(delimiter) : -1;
			if (cut >= 0) found.set(prefix + rest.slice(0, cut + delimiter.length), { folder: true });
			else found.set(k, { folder: false, o });
		}
		const all = [...found.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
		const rest = all.filter(([name]) => name > after);
		const slice = rest.slice(0, max);
		const truncated = rest.length > max;
		const items = slice
			.filter(([, v]) => !v.folder)
			.map(([k, v]) => `<Contents><Key>${esc(k)}</Key><LastModified>${v.o.modified.toISOString()}</LastModified><ETag>"${v.o.etag}"</ETag><Size>${v.o.body.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`)
			.join('');
		const common = slice
			.filter(([, v]) => v.folder)
			.map(([k]) => `<CommonPrefixes><Prefix>${esc(k)}</Prefix></CommonPrefixes>`)
			.join('');
		return xml(res, 200, `<ListBucketResult><Name>${bucketName}</Name><Prefix>${esc(prefix)}</Prefix><KeyCount>${slice.length}</KeyCount><MaxKeys>${max}</MaxKeys><IsTruncated>${truncated}</IsTruncated>${truncated ? `<NextContinuationToken>${Buffer.from(slice.at(-1)[0]).toString('base64url')}</NextContinuationToken>` : ''}${items}${common}</ListBucketResult>`);
	}

	// 멀티파트 업로드
	const uploadId = url.searchParams.get('uploadId');
	if (req.method === 'POST' && url.searchParams.has('uploads')) {
		const id = `up-${uploads.size + 1}-${Date.now()}`;
		uploads.set(id, { bucket: bucketName, key, parts: new Map() });
		return xml(res, 200, `<InitiateMultipartUploadResult><Bucket>${bucketName}</Bucket><Key>${esc(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
	}
	if (req.method === 'PUT' && uploadId && url.searchParams.has('partNumber')) {
		const up = uploads.get(uploadId);
		if (!up) return error(res, 404, 'NoSuchUpload');
		const data = await body(req);
		up.parts.set(Number(url.searchParams.get('partNumber')), data);
		res.writeHead(200, { etag: `"${md5(data)}"` });
		return res.end();
	}
	if (req.method === 'POST' && uploadId) {
		const up = uploads.get(uploadId);
		if (!up) return error(res, 404, 'NoSuchUpload');
		await body(req);
		intrude(store, bucketName, key);
		if (blocked(store.get(key), req.headers['if-match'], req.headers['if-none-match'])) return error(res, 412, 'PreconditionFailed');
		const data = Buffer.concat([...up.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v));
		const etag = `${md5(data)}-${up.parts.size}`;
		store.set(key, { body: data, etag, contentType: 'application/octet-stream', meta: {}, modified: new Date() });
		uploads.delete(uploadId);
		return xml(res, 200, `<CompleteMultipartUploadResult><Bucket>${bucketName}</Bucket><Key>${esc(key)}</Key><ETag>"${etag}"</ETag></CompleteMultipartUploadResult>`);
	}
	if (req.method === 'DELETE' && uploadId) {
		uploads.delete(uploadId);
		res.writeHead(204);
		return res.end();
	}

	if (req.method === 'PUT') {
		const copySource = req.headers['x-amz-copy-source'];
		if (copySource) {
			const [srcBucket, ...srcKey] = copySource.split('/').filter(Boolean).map(decodeURIComponent);
			const src = buckets.get(srcBucket)?.get(srcKey.join('/'));
			if (!src) return error(res, 404, 'NoSuchKey');
			intrude(store, bucketName, key);
			const match = req.headers['cf-copy-destination-if-match'];
			if (blocked(store.get(key), match, req.headers['cf-copy-destination-if-none-match'])) return error(res, 412, 'PreconditionFailed');
			const copy = { ...src, modified: new Date() };
			store.set(key, copy);
			return xml(res, 200, `<CopyObjectResult><ETag>"${copy.etag}"</ETag><LastModified>${copy.modified.toISOString()}</LastModified></CopyObjectResult>`);
		}

		const data = await body(req);
		// 본문을 다 읽은 뒤 같은 틱 안에서 조건을 검사하고 저장한다(검사와 저장 사이에 다른 요청이 끼지 못한다)
		const current = store.get(key);
		const ifMatch = req.headers['if-match']?.replaceAll('"', '');
		if (ifMatch && current?.etag !== ifMatch) return error(res, 412, 'PreconditionFailed');
		if (req.headers['if-none-match'] === '*' && current) return error(res, 412, 'PreconditionFailed');

		const meta = {};
		for (const [h, v] of Object.entries(req.headers)) if (h.startsWith('x-amz-meta-')) meta[h.slice(11)] = v;
		const obj = { body: data, etag: md5(data), contentType: req.headers['content-type'], meta, modified: new Date() };
		store.set(key, obj);
		res.writeHead(200, { etag: `"${obj.etag}"` });
		return res.end();
	}

	const obj = store.get(key);
	if (req.method === 'GET' || req.method === 'HEAD') {
		if (!obj) return error(res, 404, 'NoSuchKey');
		const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
		if (range && req.method === 'GET') {
			const start = Number(range[1]);
			const end = range[2] ? Math.min(Number(range[2]), obj.body.length - 1) : obj.body.length - 1;
			const part = obj.body.subarray(start, end + 1);
			res.writeHead(206, { ...objectHeaders(obj), 'content-length': part.length, 'content-range': `bytes ${start}-${end}/${obj.body.length}` });
			return res.end(part);
		}
		res.writeHead(200, objectHeaders(obj));
		return res.end(req.method === 'GET' ? obj.body : undefined);
	}
	if (req.method === 'DELETE') {
		store.delete(key);
		res.writeHead(204);
		return res.end();
	}
	return error(res, 405, 'MethodNotAllowed');
}).listen(port, '127.0.0.1', () => console.log(`mock s3 on ${port}`));
