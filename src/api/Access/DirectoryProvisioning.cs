using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;

namespace Bilsoft.Kuyumculuk.Api.Access;

internal sealed class DirectoryProvisioning(IHttpClientFactory clients, IConfiguration configuration)
{
    public const string ClientName = "ScimProvisioning";

    public async Task<string> CreateAsync(string email, CancellationToken cancel)
    {
        var url = configuration["IdentityProvisioning:ScimUsersEndpoint"];
        var token = configuration["IdentityProvisioning:BearerToken"];
        if (string.IsNullOrWhiteSpace(url) || string.IsNullOrWhiteSpace(token))
        {
            return "application_invite";
        }

        if (!Uri.TryCreate(url, UriKind.Absolute, out var endpoint) || endpoint.Scheme != Uri.UriSchemeHttps ||
            endpoint.UserInfo.Length != 0 || endpoint.Query.Length != 0 || endpoint.Fragment.Length != 0 ||
            !endpoint.AbsolutePath.EndsWith("/Users", StringComparison.Ordinal) ||
            token.Any(character => character is <= ' ' or > '~'))
        {
            return "provider_unavailable";
        }

        try
        {
            using var client = clients.CreateClient(ClientName);
            using var request = new HttpRequestMessage(HttpMethod.Post, endpoint);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/scim+json"));
            request.Content = JsonContent.Create(new
            {
                schemas = new[] { "urn:ietf:params:scim:schemas:core:2.0:User" },
                userName = email,
                active = true,
                emails = new[] { new { value = email, primary = true } }
            }, mediaType: new MediaTypeHeaderValue("application/scim+json"));
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancel);
            return response.StatusCode switch
            {
                HttpStatusCode.Created or HttpStatusCode.Conflict => "provider_processed",
                HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden => "application_invite",
                _ => "provider_unavailable"
            };
        }
        catch (Exception error) when (!cancel.IsCancellationRequested &&
            error is HttpRequestException or OperationCanceledException)
        {
            return "provider_unavailable";
        }
    }
}
