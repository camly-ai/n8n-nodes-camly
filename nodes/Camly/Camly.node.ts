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
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

// The Camly node: one picture and one question in, a structured answer out; plus incidents,
// cameras and the balance. Same calls as the camly / camly-ai libraries (sdk/python, sdk/js).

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

export class Camly implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Camly',
		name: 'camly',
		icon: { light: 'file:camly.svg', dark: 'file:camly.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Ask a camera picture a question in plain words, and read Camly incidents and cameras',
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
					{ name: 'Picture', value: 'picture' },
					{ name: 'Incident', value: 'incident' },
					{ name: 'Camera', value: 'camera' },
					{ name: 'Account', value: 'account' },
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
					const list = await camly(this, 'GET', '/v1/cameras');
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
