codeunit 50100 "CTS-CB Http Client"
{
    procedure Get(HttpRequestMessageType: HttpRequestMessage; Authorize: Boolean; var IHttpFactory: Interface "CTS-CB IHttpFactory"): Boolean
    var
        Dummy: Integer;
    begin
        exit(Send(HttpRequestMessageType));
    end;

    procedure Post(HttpRequestMessageType: HttpRequestMessage; Authorize: Boolean; var IHttpFactory: Interface "CTS-CB IHttpFactory"): Boolean
    var
        Dummy: Integer;
    begin
        exit(Send(HttpRequestMessageType));
    end;

    procedure Head(HttpRequestMessageType: HttpRequestMessage; Authorize: Boolean; var IHttpFactory: Interface "CTS-CB IHttpFactory"): Boolean
    var
        Dummy: Integer;
    begin
        exit(Send(HttpRequestMessageType));
    end;

    procedure PostUtility(HttpRequestMessageType: HttpRequestMessage; Authorize: Boolean; var IHttpFactory: Interface "CTS-CB IHttpFactory"): Boolean
    var
        Dummy: Integer;
    begin
        exit(Send(HttpRequestMessageType));
    end;

    procedure GetUtility(HttpRequestMessageType: HttpRequestMessage; Authorize: Boolean; var IHttpFactory: Interface "CTS-CB IHttpFactory"): Boolean
    var
        Dummy: Integer;
    begin
        exit(Send(HttpRequestMessageType));
    end;

    local procedure PostInternal(Other: Text)
    begin
        Message(Other);
    end;
}
