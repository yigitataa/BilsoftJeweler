using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;

namespace Bilsoft.Kuyumculuk.PriceTests;

internal static class ScimProvisioningFixture
{
    private const string Endpoint = "https://identity.example.test/scim/v2/Users";
    private const string Token = "scim-fixture-only";

    public static void Configure(WebApplicationBuilder builder, int status)
    {
        builder.Configuration["IdentityProvisioning:ScimUsersEndpoint"] = Endpoint;
        builder.Configuration["IdentityProvisioning:BearerToken"] = Token;
        builder.Services.AddSingleton<IHttpMessageHandlerBuilderFilter>(new Filter(status));
    }

    private sealed class Filter(int status) : IHttpMessageHandlerBuilderFilter
    {
        public Action<HttpMessageHandlerBuilder> Configure(Action<HttpMessageHandlerBuilder> next) => builder =>
        {
            next(builder);
            if (builder.Name != "ScimProvisioning") return;
            builder.PrimaryHandler.Dispose();
            builder.PrimaryHandler = new Transport(status);
        };
    }

    private sealed class Transport(int status) : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (request.Method != HttpMethod.Post || request.RequestUri?.AbsoluteUri != Endpoint ||
                request.Headers.Authorization is not { Scheme: "Bearer", Parameter: Token } ||
                request.Content?.Headers.ContentType?.MediaType != "application/scim+json")
                return new(HttpStatusCode.BadRequest);

            using var payload = JsonDocument.Parse(await request.Content.ReadAsStringAsync(cancellationToken));
            var user = payload.RootElement;
            if (user.GetProperty("schemas")[0].GetString() != "urn:ietf:params:scim:schemas:core:2.0:User" ||
                user.GetProperty("userName").GetString() != "personel@example.test" ||
                user.GetProperty("emails")[0].GetProperty("value").GetString() != "personel@example.test" ||
                !user.GetProperty("active").GetBoolean())
                return new(HttpStatusCode.BadRequest);

            return new((HttpStatusCode)status);
        }
    }
}
