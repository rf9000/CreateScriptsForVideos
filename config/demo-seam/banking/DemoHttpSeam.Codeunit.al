/// <summary>
/// DEMO SEAM. Not part of the product: added to a throwaway checkout by the demo video pipeline.
/// Lets a demo extension answer an HTTP call in-process instead of the real service.
/// </summary>
codeunit 72918824 "CTS-CB Demo Http Seam"
{
    Access = Internal;

    procedure TryAnswer(Method: Text; HttpRequestMessage: HttpRequestMessage; var IHttpFactory: Interface "CTS-CB IHttpFactory"): Boolean
    var
        DemoHttpResponse: Codeunit "CTS-CB Demo Http Response";
        RequestBody: Text;
        ResponseBody: Text;
        ETag: Text;
        StatusCode: Integer;
        Handled: Boolean;
    begin
        if HttpRequestMessage.Content().ReadAs(RequestBody) then;
        OnBeforeSend(Method, HttpRequestMessage.GetRequestUri(), RequestBody, Handled, StatusCode, ResponseBody, ETag);
        if not Handled then
            exit(false);
        DemoHttpResponse.Set(StatusCode, ResponseBody, ETag);
        IHttpFactory.SetResponse(DemoHttpResponse);
        exit(true);
    end;

    [InternalEvent(false)]
    local procedure OnBeforeSend(Method: Text; Uri: Text; RequestBody: Text; var Handled: Boolean; var StatusCode: Integer; var ResponseBody: Text; var ETag: Text)
    begin
    end;
}
