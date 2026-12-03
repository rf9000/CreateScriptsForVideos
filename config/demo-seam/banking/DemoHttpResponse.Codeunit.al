/// <summary>
/// DEMO SEAM. Not part of the product: added to a throwaway checkout by the demo video pipeline.
/// A canned response, read by callers the same way as a real one.
/// </summary>
codeunit 72918823 "CTS-CB Demo Http Response" implements "CTS-CB IHttpResponseMessage"
{
    Access = Internal;

    var
        GlobalHttpResponseMessage: HttpResponseMessage;
        GlobalErrorObject: JsonObject;
        GlobalBody: Text;
        GlobalETag: Text;
        GlobalErrorText: Text;
        GlobalStatusCode: Integer;
        GlobalErrorObjectIsSet: Boolean;
        GlobalErrorTextIsSet: Boolean;

    procedure Set(StatusCode: Integer; Body: Text; ETag: Text)
    begin
        GlobalStatusCode := StatusCode;
        GlobalBody := Body;
        GlobalETag := ETag;
    end;

    procedure IsBlockedByEnvironment(): Boolean
    begin
        exit(false);
    end;

    procedure IsSuccessStatusCode(): Boolean
    begin
        exit((GlobalStatusCode >= 200) and (GlobalStatusCode <= 299));
    end;

    procedure HttpStatusCode(): Integer
    begin
        exit(GlobalStatusCode);
    end;

    procedure ReasonPhrase(): Text
    begin
        exit('');
    end;

    procedure GetResponseBody() ResponseBody: JsonObject
    begin
        ResponseBody.ReadFrom(GlobalBody);
    end;

    procedure GetResponseBodyAsText(): Text
    begin
        exit(GlobalBody);
    end;

    procedure GetErrorResponseBody() ResponseBody: JsonObject
    begin
        if GlobalErrorObjectIsSet then
            exit(GlobalErrorObject);
        if ResponseBody.ReadFrom(GlobalBody) then;
    end;

    procedure GetErrorResponseBodyAsText(): Text
    begin
        if GlobalErrorTextIsSet then
            exit(GlobalErrorText);
        exit(GlobalBody);
    end;

    procedure GetResponseHeaders(): HttpHeaders
    begin
        exit(GlobalHttpResponseMessage.Headers());
    end;

    procedure GetEtag(): Text[30]
    begin
        exit(CopyStr(GlobalETag, 1, 30));
    end;

    procedure SetErrorResponseBody(NewErrorResponseObject: JsonObject)
    begin
        GlobalErrorObject := NewErrorResponseObject;
        GlobalErrorObjectIsSet := true;
    end;

    procedure SetErrorResponseBodyAsText(NewErrorResponseTxt: Text)
    begin
        GlobalErrorText := NewErrorResponseTxt;
        GlobalErrorTextIsSet := true;
    end;
}
