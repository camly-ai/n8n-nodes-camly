import type { IAuthenticateGeneric, ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow';

export class CamlyApi implements ICredentialType {
	name = 'camlyApi';
	displayName = 'Camly API';
	icon = { light: 'file:camly.svg', dark: 'file:camly.dark.svg' } as const;
	documentationUrl = 'https://platform.camly.ai/docs/keys';
	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description: 'A key from platform.camly.ai, API keys. A test key (cmly_sk_test_...) answers without charging.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.camly.ai',
			description: 'Leave as is, unless Camly gave you another address',
		},
	];
	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: { headers: { Authorization: '=Bearer {{$credentials.apiKey}}' } },
	};
	test: ICredentialTestRequest = {
		request: { baseURL: '={{$credentials.baseUrl}}', url: '/v1/balance' },
	};
}
