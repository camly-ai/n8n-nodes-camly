import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, sleep } from 'n8n-workflow';

// The Camly node: one picture and one question in, a structured answer out; a look-back that
// searches what a camera saw earlier; plus incidents, cameras and the balance. Same calls as the camly / camly-ai libraries (sdk/python, sdk/js).

async function camly(
	ctx: IExecuteFunctions,
	method: IHttpRequestMethods,
	path: string,
	options: { body?: IDataObject; qs?: IDataObject; headers?: IDataObject; binary?: boolean } = {},
): Promise<IDataObject> {
	const creds = await ctx.getCredentials('camlyApi');
	const request: IHttpRequestOptions = {
		method,
		url: `${String(creds.baseUrl || 'https://api.camly.ai').replace(/\/$/, '')}${path}`,
		json: !options.binary,
		body: options.body,
		qs: options.qs,
		headers: options.headers as IHttpRequestOptions['headers'],
	};
	if (options.binary) {
		request.encoding = 'arraybuffer';
		request.returnFullResponse = true;
	}
	try {
		return (await ctx.helpers.httpRequestWithAuthentication.call(ctx, 'camlyApi', request)) as IDataObject;
	} catch (error) {
		throw new NodeApiError(ctx.getNode(), error as JsonObject);
	}
}

async function pictureBase64(ctx: IExecuteFunctions, i: number): Promise<string> {
	const source = ctx.getNodeParameter('imageSource', i) as string;
	if (source === 'url') {
		const url = ctx.getNodeParameter('imageUrl', i) as string;
		const data = await ctx.helpers.httpRequest({ method: 'GET', url, encoding: 'arraybuffer', json: false });
		return Buffer.from(data as ArrayBuffer).toString('base64');
	}
	const property = ctx.getNodeParameter('binaryPropertyName', i) as string;
	ctx.helpers.assertBinaryData(i, property);
	const buffer = await ctx.helpers.getBinaryDataBuffer(i, property);
	return buffer.toString('base64');
}

// A look-back is over when its status is no longer pending or running.
const LOOKBACK_OPEN = ['pending', 'running'];

function withTimeZone(ctx: IExecuteFunctions, i: number, name: string, label: string): string {
	const value = String(ctx.getNodeParameter(name, i) ?? '').trim();
	if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(value) || Number.isNaN(Date.parse(value))) {
		throw new NodeOperationError(ctx.getNode(), `${label} needs a date and time with a time zone, such as 2026-11-30T19:30:00+01:00`, { itemIndex: i });
	}
	return value;
}

// The pictures a finished look-back kept: one per match with "best", the single match otherwise.
async function lookbackPictures(ctx: IExecuteFunctions, look: IDataObject, prefix: string, fileName: string): Promise<INodeExecutionData['binary']> {
	const id = encodeURIComponent(String(look.id));
	const paths: string[] = Array.isArray(look.matches)
		? (look.matches as IDataObject[]).filter((m) => m.picture_url).map((m) => `/v1/lookbacks/${id}/matches/${encodeURIComponent(String(m.id))}/picture`)
		: look.picture_url ? [`/v1/lookbacks/${id}/picture`] : [];
	const binary: NonNullable<INodeExecutionData['binary']> = {};
	for (const [n, path] of paths.entries()) {
		const res = (await camly(ctx, 'GET', path, { binary: true })) as unknown as { body: ArrayBuffer };
		binary[`${prefix}_${n + 1}`] = await ctx.helpers.prepareBinaryData(Buffer.from(res.body), `${fileName || String(look.id)}-${n + 1}.jpg`, 'image/jpeg');
	}
	return Object.keys(binary).length ? binary : undefined;
}

export class Camly implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Camly',
		name: 'camly',
		icon: { light: 'file:camly.svg', dark: 'file:camly.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Ask a camera picture a question in plain words, search what a camera saw earlier, and read Camly incidents and cameras',
		defaults: { name: 'Camly' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'camlyApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Account', value: 'account' },
					{ name: 'Camera', value: 'camera' },
					{ name: 'Incident', value: 'incident' },
					{ name: 'Look-Back', value: 'lookback' },
					{ name: 'Picture', value: 'picture' },
				],
				default: 'picture',
			},

			// ------------------------------------------------------------ picture
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['picture'] } },
				options: [{ name: 'Check', value: 'check', action: 'Check a picture', description: 'Ask a question about a picture and get a structured answer' }],
				default: 'check',
			},
			{
				displayName: 'Ask With',
				name: 'askWith',
				required: true,
				type: 'options',
				displayOptions: { show: { resource: ['picture'] } },
				options: [
					{ name: 'A Question', value: 'question', description: 'Write the question here' },
					{ name: 'A Saved Agent', value: 'agent', description: 'Use an agent saved in the Camly console (agt_...)' },
				],
				default: 'question',
			},
			{
				displayName: 'Type',
				name: 'checkType',
				required: true,
				type: 'options',
				displayOptions: { show: { resource: ['picture'], askWith: ['question'] } },
				options: [
					{ name: 'Yes or No (Event)', value: 'event', description: 'Is something true in the picture? Answer: flagged true or false' },
					{ name: 'Find Objects (Detect)', value: 'detect', description: 'Where are these objects? Answer: a labelled point per object' },
					{ name: 'Read Text (Read)', value: 'read', description: 'Read a plate, a meter, a container number' },
				],
				default: 'event',
			},
			{
				displayName: 'Question',
				name: 'question',
				type: 'string',
				typeOptions: { rows: 2 },
				displayOptions: { show: { resource: ['picture'], askWith: ['question'], checkType: ['event', 'read'] } },
				default: '',
				placeholder: 'Is the marked fire exit blocked?',
				required: true,
			},
			{
				displayName: 'Objects',
				name: 'classes',
				type: 'string',
				required: true,
				displayOptions: { show: { resource: ['picture'], askWith: ['question'], checkType: ['detect'] } },
				default: 'auto',
				placeholder: 'person, forklift, pallet',
				description: 'Comma-separated, or auto to find every notable object',
			},
			{
				displayName: 'Agent ID',
				name: 'agentId',
				type: 'string',
				displayOptions: { show: { resource: ['picture'], askWith: ['agent'] } },
				default: '',
				placeholder: 'agt_...',
				required: true,
			},
			{
				displayName: 'Picture From',
				name: 'imageSource',
				required: true,
				type: 'options',
				displayOptions: { show: { resource: ['picture'] } },
				options: [
					{ name: 'Binary Data of the Input', value: 'binary' },
					{ name: 'URL', value: 'url' },
				],
				default: 'binary',
			},
			{
				displayName: 'Input Binary Field',
				name: 'binaryPropertyName',
				required: true,
				type: 'string',
				displayOptions: { show: { resource: ['picture'], imageSource: ['binary'] } },
				default: 'data',
				hint: 'The name of the binary field that holds the JPEG or PNG',
			},
			{
				displayName: 'Picture URL',
				name: 'imageUrl',
				type: 'string',
				displayOptions: { show: { resource: ['picture'], imageSource: ['url'] } },
				default: '',
				placeholder: 'https://example.com/snapshot.jpg',
				required: true,
			},
			{
				displayName: 'Options',
				name: 'checkOptions',
				type: 'collection',
				placeholder: 'Add option',
				displayOptions: { show: { resource: ['picture'] } },
				default: {},
				options: [
					{
						displayName: 'Agent Version',
						name: 'version',
						type: 'string',
						default: '',
						description: 'Pin a saved agent to one version (agent mode)',
					},
					{
						displayName: 'Answer Language',
						name: 'language',
						type: 'options',
						options: [{ name: 'English', value: 'en' }, { name: 'French', value: 'fr' }],
						default: 'en',
					},
					{
						displayName: 'Context',
						name: 'context',
						type: 'string',
						default: '',
						description: 'What is normal here, in a sentence (question mode)',
					},
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description: 'Send the same key again and Camly returns the first answer without charging twice',
					},
					{
						displayName: 'Model',
						name: 'model_tier',
						type: 'options',
						options: [{ name: 'Lite', value: 'lite' }, { name: 'Pro', value: 'pro' }],
						default: 'lite',
						description: 'Pro looks harder and costs more (question mode)',
					},
				],
			},

			// ------------------------------------------------------------ look-back
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['lookback'] } },
				options: [
					{ name: 'Search', value: 'search', action: 'Search what a camera saw earlier', description: 'Search the pictures a Camly Bridge kept for a time window and get the matching ones' },
					{ name: 'Get', value: 'get', action: 'Get a look back', description: 'Read a look-back started earlier, with its pictures' },
				],
				default: 'search',
			},
			{
				displayName: 'Camera ID',
				name: 'lookbackCamera',
				type: 'string',
				displayOptions: { show: { resource: ['lookback'], operation: ['search'] } },
				default: '',
				placeholder: 'cam_...',
				required: true,
				description: 'A camera read by a Camly Bridge that keeps an archive, or a simulated camera with a test key',
			},
			{
				displayName: 'From',
				name: 'lookbackFrom',
				type: 'string',
				displayOptions: { show: { resource: ['lookback'], operation: ['search'] } },
				default: '',
				placeholder: '2026-11-30T19:28:00+01:00',
				required: true,
				description: 'Start of the window, with a time zone. An expression such as {{ $now.minus({ minutes: 10 }).toISO() }} works.',
			},
			{
				displayName: 'To',
				name: 'lookbackTo',
				type: 'string',
				displayOptions: { show: { resource: ['lookback'], operation: ['search'] } },
				default: '',
				placeholder: '2026-11-30T19:35:00+01:00',
				required: true,
				description: 'End of the window, with a time zone. A window covers 6 hours at most.',
			},
			{
				displayName: 'Search With',
				name: 'searchWith',
				required: true,
				type: 'options',
				displayOptions: { show: { resource: ['lookback'], operation: ['search'] } },
				options: [
					{ name: 'Items to Find', value: 'find', description: 'Describe the objects that must be in the picture' },
					{ name: 'A Yes or No Question', value: 'question', description: 'The picture matches when the answer is yes' },
					{ name: 'A Saved Agent', value: 'agent', description: 'Use an agent saved in the Camly console (agt_...)' },
				],
				default: 'find',
			},
			{
				displayName: 'Items',
				name: 'findItems',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true, maxAllowedFields: 5 },
				displayOptions: { show: { resource: ['lookback'], operation: ['search'], searchWith: ['find'] } },
				default: { item: [{ description: '', count: 1 }] },
				placeholder: 'Add item',
				description: '1 to 5 items. Each one needs a description, a key of your item library, or both.',
				options: [
					{
						displayName: 'Item',
						name: 'item',
						values: [
							{ displayName: 'Description', name: 'description', type: 'string', default: '', placeholder: 'a sandwich wrapped in white paper' },
							{ displayName: 'Count', name: 'count', type: 'number', typeOptions: { minValue: 1 }, default: 1, description: 'The least you want to see' },
							{ displayName: 'Library Key', name: 'key', type: 'string', default: '', placeholder: 'white_wrap', description: 'The key of an item saved in your Camly item library' },
						],
					},
				],
			},
			{
				displayName: 'Question',
				name: 'lookbackQuestion',
				type: 'string',
				typeOptions: { rows: 2 },
				displayOptions: { show: { resource: ['lookback'], operation: ['search'], searchWith: ['question'] } },
				default: '',
				placeholder: 'Is a delivery person standing at the counter?',
				required: true,
			},
			{
				displayName: 'Agent ID',
				name: 'lookbackAgent',
				type: 'string',
				displayOptions: { show: { resource: ['lookback'], operation: ['search'], searchWith: ['agent'] } },
				default: '',
				placeholder: 'agt_...',
				required: true,
			},
			{
				displayName: 'Return',
				name: 'lookbackResults',
				required: true,
				type: 'options',
				displayOptions: { show: { resource: ['lookback'], operation: ['search'] } },
				options: [
					{ name: 'The First Match', value: 'first', description: 'Stop at the first picture that matches: the cheapest' },
					{ name: 'The Best Matches', value: 'best', description: 'Check the whole window and keep the best pictures, ranked' },
				],
				default: 'first',
			},
			{
				displayName: 'Look-Back ID',
				name: 'lookbackId',
				type: 'string',
				displayOptions: { show: { resource: ['lookback'], operation: ['get'] } },
				default: '',
				placeholder: 'lbk_...',
				required: true,
			},
			{
				displayName: 'Wait for the Result',
				name: 'lookbackWait',
				required: true,
				type: 'boolean',
				displayOptions: { show: { resource: ['lookback'] } },
				default: true,
				description: 'Whether to wait until the search is over. When off, the node returns at once and the status may still be pending or running.',
			},
			{
				displayName: 'Download the Pictures',
				name: 'lookbackDownload',
				required: true,
				type: 'boolean',
				displayOptions: { show: { resource: ['lookback'] } },
				default: true,
				description: 'Whether to put the matching pictures in binary fields (picture_1, picture_2...) once the search has found them',
			},
			{
				displayName: 'Options',
				name: 'lookbackOptions',
				type: 'collection',
				placeholder: 'Add option',
				displayOptions: { show: { resource: ['lookback'] } },
				default: {},
				options: [
					{ displayName: 'Agent Version', name: 'agent_version', type: 'number', typeOptions: { minValue: 1 }, default: 1, description: 'Pin a saved agent to one version (search with a saved agent)' },
					{ displayName: 'Answer Language', name: 'language', type: 'options', options: [{ name: 'English', value: 'en' }, { name: 'French', value: 'fr' }], default: 'en' },
					{ displayName: 'Binary Field Prefix', name: 'prefix', type: 'string', default: 'picture', description: 'The pictures go to prefix_1, prefix_2' },
					{ displayName: 'Context', name: 'context', type: 'string', default: '', description: 'What is normal here, in a sentence' },
					{ displayName: 'File Name', name: 'fileName', type: 'string', default: '', placeholder: 'order-4F2-picture', description: 'The pictures are named name-1.jpg, name-2.jpg and so on. Left empty: the ID of the look-back.' },
					{ displayName: 'Max Pictures', name: 'max_pictures', type: 'number', typeOptions: { minValue: 1, maxValue: 360 }, default: 60, description: 'The most pictures the search may check. Each one is charged as a check.' },
					{ displayName: 'Max Wait (Seconds)', name: 'maxWait', type: 'number', typeOptions: { minValue: 5, maxValue: 3600 }, default: 300, description: 'Stop waiting after this long and return the look-back as it is' },
					{ displayName: 'Only Pictures With Motion', name: 'only_motion', type: 'boolean', default: false, description: 'Whether to check only the pictures kept because something moved' },
					{ displayName: 'Scene Condition', name: 'condition', type: 'string', default: '', placeholder: 'a delivery person stands at the counter', description: 'With items to find: something else that must be true in the picture' },
					{ displayName: 'Top', name: 'top', type: 'number', typeOptions: { minValue: 1, maxValue: 5 }, default: 3, description: 'With the best matches: how many pictures to keep' },
				],
			},

			// ------------------------------------------------------------ incident
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['incident'] } },
				options: [
					{ name: 'Get', value: 'get', action: 'Get an incident' },
					{ name: 'Get Many', value: 'getAll', action: 'Get many incidents' },
					{ name: 'Get Evidence Picture', value: 'evidence', action: 'Get the evidence picture of an incident' },
				],
				default: 'getAll',
			},
			{
				displayName: 'Incident ID',
				name: 'incidentId',
				type: 'string',
				displayOptions: { show: { resource: ['incident'], operation: ['get', 'evidence'] } },
				default: '',
				placeholder: 'inc_...',
				required: true,
			},
			{
				displayName: 'Filters',
				name: 'incidentFilters',
				type: 'collection',
				placeholder: 'Add filter',
				displayOptions: { show: { resource: ['incident'], operation: ['getAll'] } },
				default: {},
				options: [
					{ displayName: 'Status', name: 'status', type: 'options', options: [{ name: 'Open', value: 'open' }, { name: 'Closed', value: 'closed' }], default: 'open' },
					{ displayName: 'Camera ID', name: 'camera', type: 'string', default: '' },
					{ displayName: 'Monitor ID', name: 'monitor', type: 'string', default: '' },
					{ displayName: 'Limit', name: 'limit', type: 'number', typeOptions: { minValue: 1, maxValue: 100 }, default: 50, description: 'Max number of results to return' },
				],
			},
			{
				displayName: 'Put Picture in Field',
				name: 'binaryOutput',
				required: true,
				type: 'string',
				displayOptions: { show: { resource: ['incident'], operation: ['evidence'] } },
				default: 'data',
			},

			// ------------------------------------------------------------ camera
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['camera'] } },
				options: [
					{ name: 'Get', value: 'get', action: 'Get a camera' },
					{ name: 'Get Many', value: 'getAll', action: 'Get many cameras' },
				],
				default: 'getAll',
			},
			{
				displayName: 'Camera ID',
				name: 'cameraId',
				type: 'string',
				displayOptions: { show: { resource: ['camera'], operation: ['get'] } },
				default: '',
				placeholder: 'cam_...',
				required: true,
			},
			{
				displayName: 'Filters',
				name: 'cameraFilters',
				type: 'collection',
				placeholder: 'Add filter',
				displayOptions: { show: { resource: ['camera'], operation: ['getAll'] } },
				default: {},
				options: [
					{ displayName: 'Bridge ID', name: 'bridge', type: 'string', default: '', placeholder: 'br_...', description: 'Only the cameras read by this Camly Bridge' },
					{ displayName: 'Tag', name: 'tag', type: 'string', default: '', placeholder: 'store-8841', description: 'Only the cameras with exactly this tag, for example the ID of a site' },
				],
			},

			// ------------------------------------------------------------ account
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['account'] } },
				options: [{ name: 'Get Balance', value: 'balance', action: 'Get the balance' }],
				default: 'balance',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;

				if (resource === 'picture' && operation === 'check') {
					const askWith = this.getNodeParameter('askWith', i) as string;
					const opts = this.getNodeParameter('checkOptions', i, {}) as IDataObject;
					const body: IDataObject = { image: await pictureBase64(this, i) };
					if (askWith === 'agent') {
						body.agent = this.getNodeParameter('agentId', i) as string;
						if (opts.version) body.version = String(opts.version);
					} else {
						const type = this.getNodeParameter('checkType', i) as string;
						const config: IDataObject = { type };
						if (type === 'detect') {
							const classes = (this.getNodeParameter('classes', i, '') as string).split(',').map((c) => c.trim()).filter(Boolean);
							config.classes = classes.length && !(classes.length === 1 && classes[0].toLowerCase() === 'auto') ? classes : 'auto';
						} else {
							config.question = this.getNodeParameter('question', i) as string;
						}
						for (const k of ['context', 'model_tier', 'language']) if (opts[k]) config[k] = opts[k];
						body.config = config;
					}
					const headers = opts.idempotencyKey ? { 'Idempotency-Key': String(opts.idempotencyKey) } : undefined;
					out.push({ json: await camly(this, 'POST', '/v1/runs', { body, headers }), pairedItem: { item: i } });
				} else if (resource === 'lookback' && (operation === 'search' || operation === 'get')) {
					const opts = this.getNodeParameter('lookbackOptions', i, {}) as IDataObject;
					let look: IDataObject;
					if (operation === 'search') {
						const camera = this.getNodeParameter('lookbackCamera', i) as string;
						const searchWith = this.getNodeParameter('searchWith', i) as string;
						const results = this.getNodeParameter('lookbackResults', i) as string;
						const body: IDataObject = { from: withTimeZone(this, i, 'lookbackFrom', 'From'), to: withTimeZone(this, i, 'lookbackTo', 'To'), results };
						if (searchWith === 'agent') {
							body.agent = this.getNodeParameter('lookbackAgent', i) as string;
							if (opts.agent_version) body.agent_version = Number(opts.agent_version);
						} else {
							const config: IDataObject = { type: searchWith === 'find' ? 'find' : 'event' };
							if (searchWith === 'find') {
								const rows = ((this.getNodeParameter('findItems', i, {}) as IDataObject).item || []) as IDataObject[];
								const wanted = rows
									.map((r) => ({ key: String(r.key || '').trim(), description: String(r.description || '').trim(), count: Number(r.count) || 1 }))
									.filter((r) => r.key || r.description)
									.map((r) => ({ ...(r.key ? { item: r.key } : {}), ...(r.description ? { description: r.description } : {}), ...(r.count > 1 ? { count: r.count } : {}) }));
								if (!wanted.length) throw new NodeOperationError(this.getNode(), 'Add at least one item to find, with a description or a library key', { itemIndex: i });
								config.items = wanted;
								if (opts.condition) config.question = opts.condition;
							} else {
								config.question = this.getNodeParameter('lookbackQuestion', i) as string;
							}
							for (const k of ['context', 'language']) if (opts[k]) config[k] = opts[k];
							body.config = config;
						}
						if (results === 'best' && opts.top) body.top = Number(opts.top);
						if (opts.max_pictures) body.max_pictures = Number(opts.max_pictures);
						if (opts.only_motion !== undefined) body.only_motion = Boolean(opts.only_motion);
						look = await camly(this, 'POST', `/v1/cameras/${encodeURIComponent(camera)}/lookback`, { body });
					} else {
						const id = this.getNodeParameter('lookbackId', i) as string;
						look = await camly(this, 'GET', `/v1/lookbacks/${encodeURIComponent(id)}`);
					}
					if (this.getNodeParameter('lookbackWait', i, true) as boolean) {
						const until = Date.now() + (Number(opts.maxWait) || 300) * 1000;
						let pause = 2000;
						while (LOOKBACK_OPEN.includes(String(look.status)) && Date.now() < until) {
							await sleep(Math.min(pause, Math.max(until - Date.now(), 0)));
							pause = Math.min(pause * 1.5, 10000);
							look = await camly(this, 'GET', `/v1/lookbacks/${encodeURIComponent(String(look.id))}`);
						}
					}
					const binary = look.status === 'found' && (this.getNodeParameter('lookbackDownload', i, true) as boolean)
						? await lookbackPictures(this, look, String(opts.prefix || 'picture'), String(opts.fileName || '').trim())
						: undefined;
					out.push({ json: look, ...(binary ? { binary } : {}), pairedItem: { item: i } });
				} else if (resource === 'incident' && operation === 'get') {
					const id = this.getNodeParameter('incidentId', i) as string;
					out.push({ json: await camly(this, 'GET', `/v1/incidents/${encodeURIComponent(id)}`), pairedItem: { item: i } });
				} else if (resource === 'incident' && operation === 'getAll') {
					const qs = this.getNodeParameter('incidentFilters', i, {}) as IDataObject;
					const list = await camly(this, 'GET', '/v1/incidents', { qs });
					for (const row of (list.data || []) as IDataObject[]) out.push({ json: row, pairedItem: { item: i } });
				} else if (resource === 'incident' && operation === 'evidence') {
					const id = this.getNodeParameter('incidentId', i) as string;
					const field = this.getNodeParameter('binaryOutput', i) as string;
					const res = (await camly(this, 'GET', `/v1/incidents/${encodeURIComponent(id)}/evidence`, { binary: true })) as unknown as {
						body: ArrayBuffer;
						headers?: IDataObject;
					};
					const type = String(res.headers?.['content-type'] || 'image/jpeg');
					const binary = await this.helpers.prepareBinaryData(Buffer.from(res.body), `${id}.${type.includes('png') ? 'png' : 'jpg'}`, type);
					out.push({ json: { incident: id }, binary: { [field]: binary }, pairedItem: { item: i } });
				} else if (resource === 'camera' && operation === 'get') {
					const id = this.getNodeParameter('cameraId', i) as string;
					out.push({ json: await camly(this, 'GET', `/v1/cameras/${encodeURIComponent(id)}`), pairedItem: { item: i } });
				} else if (resource === 'camera' && operation === 'getAll') {
					const filters = this.getNodeParameter('cameraFilters', i, {}) as IDataObject;
					const qs: IDataObject = {};
					for (const k of ['bridge', 'tag']) if (filters[k]) qs[k] = filters[k];
					const list = await camly(this, 'GET', '/v1/cameras', { qs });
					for (const row of (list.data || []) as IDataObject[]) out.push({ json: row, pairedItem: { item: i } });
				} else if (resource === 'account' && operation === 'balance') {
					out.push({ json: await camly(this, 'GET', '/v1/balance'), pairedItem: { item: i } });
				} else {
					throw new NodeOperationError(this.getNode(), `Unknown operation ${resource}/${operation}`, { itemIndex: i });
				}
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				if (error instanceof NodeApiError) throw new NodeApiError(this.getNode(), error as unknown as JsonObject, { itemIndex: i });
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}
		return [out];
	}
}
