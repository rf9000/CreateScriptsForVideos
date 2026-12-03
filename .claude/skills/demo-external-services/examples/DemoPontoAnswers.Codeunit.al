// Worked example of the recipe ponto-assisted-setup: answers the Ponto calls of the assisted setup through the demo seam.
codeunit 50001 "Demo Ponto Answers"
{
    Access = Internal;
    Permissions =
        tabledata "CTS-CB Url" = RIM,
        tabledata "CTS-CB Bank" = R,
        tabledata "CTS-CB Bank System" = R;

    var
        HostTok: Label 'https://demo.invalid/public-api/v1/%1/', Locked = true;

    [EventSubscriber(ObjectType::Codeunit, Codeunit::"CTS-CB Demo Http Seam", OnBeforeSend, '', false, false)]
    local procedure AnswerPonto(Method: Text; Uri: Text; RequestBody: Text; var Handled: Boolean; var StatusCode: Integer; var ResponseBody: Text; var ETag: Text)
    var
        EntryId: Text;
    begin
        if Method = 'HEAD' then begin
            AnswerSetupUpToDate(Uri, Handled, StatusCode, ETag);
            exit;
        end;
        if IsCall(Uri, 'GetAuthCode') then begin
            Reply(NewEntry('auth'), Handled, StatusCode, ResponseBody);
            exit;
        end;
        if IsCall(Uri, 'Accounts') then begin
            Reply(NewEntry('acc'), Handled, StatusCode, ResponseBody);
            exit;
        end;
        if IsCall(Uri, 'PaymentActivationStatus') then begin
            Reply(NewEntry('actst'), Handled, StatusCode, ResponseBody);
            exit;
        end;
        if IsCall(Uri, 'PaymentActivation') then begin
            Reply(NewEntry('act'), Handled, StatusCode, ResponseBody);
            exit;
        end;
        if IsCall(Uri, 'DeleteAsyncStatus') then begin
            Reply('{}', Handled, StatusCode, ResponseBody);
            exit;
        end;
        if not IsCall(Uri, 'GetAsyncStatus') then
            exit;

        EntryId := StatusEntryId(RequestBody);
        case true of
            EntryId.StartsWith('auth-'):
                Reply(Envelope(StrSubstNo('{"url":"https://demo.invalid/ponto/consent","token-status-entry-id":"%1"}', NewId('tok'))), Handled, StatusCode, ResponseBody);
            EntryId.StartsWith('tok-'):
                Reply(Envelope('{"authentication-items":{"access-token":"demo-access-token","refresh-token":"demo-refresh-token","ponto-organization-id":"demo-organization-id","scope":"ai pi"}}'), Handled, StatusCode, ResponseBody);
            EntryId.StartsWith('acc-'):
                Reply(Envelope('{"accounts":[{"ponto-account-id":"demo-ponto-account-1","reference":"BE68539007547034","reference-type":"IBAN","deprecated":false}]}'), Handled, StatusCode, ResponseBody);
            EntryId.StartsWith('act-'):
                Reply(Envelope('{"activation-state":"NotRequested","activation-url":"https://demo.invalid/ponto/activate"}'), Handled, StatusCode, ResponseBody);
            EntryId.StartsWith('actst-'):
                Reply(Envelope('{"activation-state":"NotRequested"}'), Handled, StatusCode, ResponseBody);
        end;
    end;

    /// <summary>
    /// The wizard asks the setup storage whether the demo bank and its bank system changed (HEAD, compares ETag).
    /// Answering with the stored ETag means "up to date", so no setup file is fetched for them.
    /// </summary>
    local procedure AnswerSetupUpToDate(Uri: Text; var Handled: Boolean; var StatusCode: Integer; var ETag: Text)
    var
        Bank: Record "CTS-CB Bank";
        BankSystem: Record "CTS-CB Bank System";
        Urls: Codeunit "CTS-CB Urls";
    begin
        if LowerCase(Uri) = LowerCase(Urls.GetDataEndpoint(Enum::"CTS-CB File Category"::Bank, 'PONTO-NEW')) then
            if Bank.Get('PONTO-NEW') then
                ETag := Bank.ETag;
        if LowerCase(Uri) = LowerCase(Urls.GetDataEndpoint(Enum::"CTS-CB File Category"::"Bank System", 'PONTO')) then
            if BankSystem.Get('PONTO') then
                ETag := BankSystem.ETag;
        if ETag = '' then
            exit;
        Handled := true;
        StatusCode := 200;
    end;

    [EventSubscriber(ObjectType::Codeunit, Codeunit::"CTS-CB Import Setup", OnAfterImportGeneralSetup, '', false, false)]
    local procedure KeepUrlRows(ManualImport: Boolean; Force: Boolean)
    begin
        EnsureUrlRows();
    end;

    /// <summary>The setup data may not carry every row (PaymentActivation comes with a later setup-files branch).</summary>
    procedure EnsureUrlRows()
    var
        Name: Text;
    begin
        foreach Name in CallNames() do
            EnsureUrlRow(Name);
    end;

    local procedure CallNames() Names: List of [Text]
    begin
        Names.Add('GetAuthCode');
        Names.Add('GetAsyncStatus');
        Names.Add('DeleteAsyncStatus');
        Names.Add('Accounts');
        Names.Add('RefreshToken');
        Names.Add('PaymentActivation');
        Names.Add('PaymentActivationStatus');
    end;

    local procedure EnsureUrlRow(Name: Text)
    var
        Url: Record "CTS-CB Url";
    begin
        if Url.Get(Name) then
            if Url.Value <> '' then
                exit;
        Url.Init();
        Url.Name := CopyStr(Name, 1, MaxStrLen(Url.Name));
        Url.Value := CopyStr(HostTok + LowerCase(Name), 1, MaxStrLen(Url.Value));
        if not Url.Insert() then
            Url.Modify();
    end;

    /// <summary>True when the request goes to the URL the row Name resolves to for the Ponto bank system.</summary>
    local procedure IsCall(Uri: Text; Name: Text): Boolean
    var
        Urls: Codeunit "CTS-CB Urls";
        Pattern: Text;
    begin
        Pattern := Urls.GetUrl(Name);
        if Pattern = '' then
            exit(false);
        exit(LowerCase(Uri) = LowerCase(StrSubstNo(Pattern, 'ponto')));
    end;

    local procedure StatusEntryId(RequestBody: Text): Text
    var
        Json: JsonObject;
        Token: JsonToken;
    begin
        if not Json.ReadFrom(RequestBody) then
            exit('');
        if not Json.Get('status-entry-id', Token) then
            exit('');
        exit(Token.AsValue().AsText());
    end;

    local procedure NewEntry(Kind: Text): Text
    begin
        exit(StrSubstNo('{"status-entry-id":"%1"}', NewId(Kind)));
    end;

    local procedure NewId(Kind: Text): Text
    begin
        exit(Kind + '-' + DelChr(Format(CreateGuid()), '=', '{}'));
    end;

    local procedure Envelope(Content: Text): Text
    var
        Base64Convert: Codeunit "Base64 Convert";
        Json: JsonObject;
        Result: Text;
    begin
        Json.Add('status', 'Completed');
        Json.Add('content', Base64Convert.ToBase64(Content));
        Json.WriteTo(Result);
        exit(Result);
    end;

    local procedure Reply(Body: Text; var Handled: Boolean; var StatusCode: Integer; var ResponseBody: Text)
    begin
        Handled := true;
        StatusCode := 200;
        ResponseBody := Body;
    end;
}
