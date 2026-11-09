import { assertCompanySettingsAccess } from './company-settings-access.js';

describe('company-wide settings authorization', () => {
  it.each([
    { role: 'OWNER', unitAccessMode: 'ALL' },
    { role: 'ADMIN', unitAccessMode: 'ALL' },
  ])('allows a current $role with company-wide rights', async member => {
    const findFirst = vi.fn().mockResolvedValue(member);
    await assertCompanySettingsAccess({membership:{findFirst}} as never,'company','user');
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
      companyId:'company',userId:'user',isActive:true,
      role:{in:['OWNER','ADMIN']},user:{isActive:true},
      company:{isActive:true,administrativeStatus:'ACTIVE'},
    })}));
  });
  it.each([null,{role:'ADMIN',unitAccessMode:'SELECTED'},{role:'ADMIN',unitAccessMode:'UNKNOWN'}])('denies missing or branch-limited membership %#',async member=>{
    await expect(assertCompanySettingsAccess({membership:{findFirst:vi.fn().mockResolvedValue(member)}} as never,'company','user')).rejects.toMatchObject({response:{code:'COMPANY_SETTINGS_ACCESS_REQUIRED'}});
  });
});
