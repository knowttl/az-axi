const ARM = "https://management.azure.com";
export const TRACKING_VERSION = "2025-04-01";

export function deploymentRecord(id: string, provisioningState = "Accepted") {
  return {
    id,
    name: "dep1",
    type: "Microsoft.Resources/deployments",
    location: "eastus",
    properties: { mode: "Incremental", provisioningState },
  };
}

export function deploymentOperationUrl(id: string) {
  return `${ARM}${id}/operationStatuses/00000000-0000-0000-0000-000000000001?api-version=${TRACKING_VERSION}`;
}

export const deploymentBody = {
  location: "eastus",
  properties: {
    mode: "Incremental",
    template: {
      $schema: "https://schema.management.azure.com/schemas/2018-05-01/subscriptionDeploymentTemplate.json#",
      contentVersion: "1.0.0.0",
      resources: [],
    },
  },
};

export function fluxTracking(resourceGroup: string) {
  const path = `${resourceGroup}/providers/Microsoft.Kubernetes/connectedClusters/cluster1/providers/Microsoft.KubernetesConfiguration/fluxConfigurations/config1`;
  const operationPath = `${path}/operations/00000000-0000-0000-0000-000000000001`;
  const body = { properties: { suspend: true } };
  return {
    path,
    body,
    operationUrl: `${ARM}${operationPath}?api-version=${TRACKING_VERSION}`,
    operationPath,
    record: {
      id: path,
      name: "config1",
      type: "Microsoft.KubernetesConfiguration/fluxConfigurations",
      properties: { ...body.properties, provisioningState: "Updating" },
    },
  };
}
