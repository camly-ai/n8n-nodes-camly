import { createHmac, timingSafeEqual } from 'crypto';
import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes } from 'n8n-workflow';

// Starts a workflow when a Camly incident opens, changes or closes. On activation it registers
// this workflow's webhook address with Camly (POST /v1/webhook-endpoints) and keeps the signing
// secret; every call is checked against `Camly-Signature: t=<unix>,v1=<hex HMAC-SHA256 of
// "t." + raw body>` (5 minutes of tolerance) before the workflow runs.

const TOLERANCE_SECONDS = 300;

export function signatureIsValid(header: string, rawBody: Buffer | string, secret: string, now = Date.now() / 1000): boolean {
	const parts: Record<string, string> = {};
	for (const piece of String(header || '').split(',')) {
		const [k, v] = piece.split('=', 2);
		if (k && v) parts[k.trim()] = v.trim();
	}
	const t = Number(parts.t);
	if (!parts.v1 || !Number.isFinite(t) || Math.abs(now - t) > TOLERANCE_SECONDS) return false;
	const expected = createHmac('sha256', secret).update(`${parts.t}.`).update(rawBody).digest('hex');
	const a = Buffer.from(expected, 'hex');
	const b = Buffer.from(parts.v1, 'hex');
	return a.length === b.length && timingSafeEqual(a, b);
}

async function camly(ctx: IHookFunctions, method: 'GET' | 'POST' | 'DELETE', path: string, body?: IDataObject): Promise<IDataObject> {
	const creds = await ctx.getCredentials('camlyApi');
	try {
		return (await ctx.helpers.httpRequestWithAuthentication.call(ctx, 'camlyApi', {
			method,
			url: `${String(creds.baseUrl || 'https://api.camly.ai').replace(/\/$/, '')}${path}`,
			json: true,
			body,
		})) as IDataObject;
	} catch (error) {
		throw new NodeApiError(ctx.getNode(), error as JsonObject);
	}
}

export class CamlyTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Camly Trigger',
		name: 'camlyTrigger',
		icon: { light: 'file:camly.svg', dark: 'file:camly.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when a Camly camera incident opens, changes or closes',
		defaults: { name: 'Camly Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'camlyApi', required: true }],
		webhooks: [{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }],
		properties: [
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				options: [
					{ name: 'Incident Opened', value: 'incident.opened', description: 'A monitor saw what it watches for' },
					{ name: 'Incident Updated', value: 'incident.updated' },
					{ name: 'Incident Closed', value: 'incident.closed' },
				],
				default: ['incident.opened'],
				required: true,
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				options: [
					{
						displayName: 'Only From Camera ID',
						name: 'camera',
						type: 'string',
						default: '',
						placeholder: 'cam_...',
						description: 'Leave empty for every camera',
					},
				],
			},
			{
				displayName:
					'The workflow must be reachable from the internet for Camly to call it. With a test key, only test monitors send events; with a live key, live ones.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				if (!data.endpointId) return false;
				const list = await camly(this, 'GET', '/v1/webhook-endpoints');
				const url = this.getNodeWebhookUrl('default');
				return ((list.data || []) as IDataObject[]).some((e) => e.id === data.endpointId && e.url === url);
			},
			async create(this: IHookFunctions): Promise<boolean> {
				const url = this.getNodeWebhookUrl('default') as string;
				const events = this.getNodeParameter('events') as string[];
				const endpoint = await camly(this, 'POST', '/v1/webhook-endpoints', { url, event_types: events });
				const data = this.getWorkflowStaticData('node');
				data.endpointId = endpoint.id;
				data.secret = endpoint.secret;
				return true;
			},
			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				if (data.endpointId) {
					try {
						await camly(this, 'DELETE', `/v1/webhook-endpoints/${data.endpointId}`);
					} catch (error) {
						// Already removed on the Camly side: nothing left to clean up.
						this.logger.warn(`Camly webhook endpoint ${String(data.endpointId)} not deleted: ${(error as Error).message}`);
					}
				}
				delete data.endpointId;
				delete data.secret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject() as unknown as { rawBody?: Buffer; body: IDataObject; headers: Record<string, string> };
		const res = this.getResponseObject();
		const secret = this.getWorkflowStaticData('node').secret as string | undefined;
		const raw = req.rawBody ?? Buffer.from(JSON.stringify(req.body));
		if (!secret || !signatureIsValid(req.headers['camly-signature'], raw, secret)) {
			res.status(401).send('bad signature');
			return { noWebhookResponse: true };
		}
		const event = req.body as IDataObject;
		const camera = ((this.getNodeParameter('options', {}) as IDataObject).camera as string) || '';
		const incident = ((event.data as IDataObject) || {}).incident as IDataObject | undefined;
		if (camera && incident && incident.camera !== camera) {
			res.status(200).send('ignored');
			return { noWebhookResponse: true };
		}
		return { workflowData: [this.helpers.returnJsonArray([event])] };
	}
}
