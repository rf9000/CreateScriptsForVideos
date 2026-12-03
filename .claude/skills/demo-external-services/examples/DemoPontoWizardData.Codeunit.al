// Worked example of the recipe ponto-assisted-setup: a bank with no Ponto consent yet, and the bank account the wizard links.
codeunit 50002 "Demo Ponto Wizard Data"
{
    Access = Internal;
    Permissions =
        tabledata "Bank Account" = RIM,
        tabledata "CTS-CB Bank" = RIM,
        tabledata "CTS-CB Bank System" = RIM,
        tabledata "CTS-CB Bank System Mapping2" = RIM,
        tabledata "CTS-CB Bank System Active Map" = RIM;
    Subtype = Install;

    trigger OnInstallAppPerCompany()
    begin
        Seed();
    end;

    var
        BankSystemCodeTok: Label 'PONTO', Locked = true;
        BankCodeTok: Label 'PONTO-NEW', Locked = true;
        BankAccountNoTok: Label 'PONTO-NEW', Locked = true;
        IbanTok: Label 'BE68539007547034', Locked = true;
        ETagTok: Label 'DEMO-SEAM', Locked = true;

    procedure Seed()
    var
        DemoPontoAnswers: Codeunit "Demo Ponto Answers";
    begin
        CreateBankSystem();
        CreateBank();
        CreateMapping();
        CreateActiveMap();
        CreateBankAccount();
        DemoPontoAnswers.EnsureUrlRows();
    end;

    local procedure CreateBankSystem()
    var
        BankSystem: Record "CTS-CB Bank System";
    begin
        if not BankSystem.Get(BankSystemCodeTok) then begin
            BankSystem.Init();
            BankSystem.Code := BankSystemCodeTok;
            BankSystem.Name := 'Ponto';
            BankSystem."Communication Type" := Enum::"CTS-CB Communication Type"::Ponto;
            BankSystem.Insert();
        end;
        // A non-empty ETag lets the demo answer "setup is up to date" on the HEAD check.
        if BankSystem.ETag = '' then begin
            BankSystem.ETag := ETagTok;
            BankSystem.Modify();
        end;
    end;

    local procedure CreateBank()
    var
        Bank: Record "CTS-CB Bank";
    begin
        if not Bank.Get(BankCodeTok) then begin
            Bank.Init();
            Bank.Code := BankCodeTok;
            Bank.Name := 'Ponto New Bank';
            Bank.Insert();
        end;
        if Bank.ETag = '' then begin
            Bank.ETag := ETagTok;
            Bank.Modify();
        end;
    end;

    /// <summary>The wizard reads this table to decide that the bank is supported and which bank system serves it.</summary>
    local procedure CreateMapping()
    var
        BankSystemMapping2: Record "CTS-CB Bank System Mapping2";
    begin
        if BankSystemMapping2.Get(BankCodeTok, BankSystemCodeTok, Enum::"CTS-CB Communication Type"::Ponto) then
            exit;
        BankSystemMapping2.Init();
        BankSystemMapping2."Bank Code" := BankCodeTok;
        BankSystemMapping2."Bank System Code" := BankSystemCodeTok;
        BankSystemMapping2."Supported Communication" := Enum::"CTS-CB Communication Type"::Ponto;
        BankSystemMapping2."Bank System Description" := 'Ponto';
        BankSystemMapping2."Search Name" := 'PONTO';
        BankSystemMapping2.Insert(true);
    end;

    local procedure CreateActiveMap()
    var
        ActiveMap: Record "CTS-CB Bank System Active Map";
    begin
        if ActiveMap.Get(BankCodeTok, BankSystemCodeTok, Enum::"CTS-CB Import/Export Comm Type"::Direct) then
            exit;
        ActiveMap.Init();
        ActiveMap."Bank Code" := BankCodeTok;
        ActiveMap."Bank System Code" := BankSystemCodeTok;
        ActiveMap.ImportExportCommType := Enum::"CTS-CB Import/Export Comm Type"::Direct;
        ActiveMap.Active := true;
        ActiveMap.Insert();
    end;

    local procedure CreateBankAccount()
    var
        BankAccount: Record "Bank Account";
        BankAccountPostingGroup: Record "Bank Account Posting Group";
    begin
        if BankAccount.Get(BankAccountNoTok) then
            exit;
        BankAccount.Init();
        BankAccount."No." := BankAccountNoTok;
        BankAccount.Name := 'Ponto New Bank Account';
        BankAccount.IBAN := IbanTok;
        BankAccount."CTS-CB Bank Code" := BankCodeTok;
        if BankAccountPostingGroup.FindFirst() then
            BankAccount."Bank Acc. Posting Group" := BankAccountPostingGroup.Code;
        BankAccount.Insert();
    end;
}
