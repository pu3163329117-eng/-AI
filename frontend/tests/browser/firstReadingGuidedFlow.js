async page => {
  if(new URL(page.url()).hostname!=='127.0.0.1') throw Error('local synthetic preview required');
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('textbox',{name:'怎么称呼你？'}).fill('新生流程本机');
  await page.getByRole('radio',{name:'高中'}).check();
  await page.getByRole('button',{name:'保存资料，查看推荐文章'}).click();
  const begin=page.getByRole('button',{name:'开始第一题',exact:true});
  await begin.waitFor();
  const names=await page.locator('.first-reading-guide__steps strong').allInnerTexts();
  if(names.join('/')!=='读一句/选词义/选依据') throw Error('steps');
  const homeUrl = page.url();
  await begin.click();
  await page.getByRole('radiogroup',{name:'选择词义'}).waitFor();
  await page.getByRole('radio',{name:'归依、志同道合'}).check();
  const confirmButtons = page.getByRole('button',{name:'确认词义，找依据',exact:true});
  if(await confirmButtons.count()!==1 || await page.getByRole('main').count()!==1) throw Error('duplicate training surface');
  await confirmButtons.click();
  await page.getByRole('radiogroup',{name:'本段候选原句'}).waitFor();
  await page.reload();
  await page.getByRole('radio',{name:'微斯人，吾谁与归？',exact:true}).check();
  await page.getByRole('button',{name:'保存并继续',exact:true}).click();
  await page.getByRole('radio',{name:'赞许、认可'}).waitFor();
  await page.goto(homeUrl);
  const resume=page.getByRole('button',{name:'继续学习',exact:false});
  await resume.first().waitFor();
  if(await begin.isVisible()) throw Error('reopened after first task');
  await resume.first().click();
  await page.getByRole('radio',{name:'赞许、认可'}).check();
  if(await confirmButtons.count()!==1 || await page.getByRole('main').count()!==1) throw Error('duplicate training surface');
  await confirmButtons.click();
  await page.getByRole('radio',{name:/合读相邻两句/}).check();
  await page.getByRole('button',{name:'完成并看结果'}).click();
  await page.locator('#summary-title').waitFor();
  return {names,refreshed:true,resumed:true,saved:await page.locator('#summary-title').innerText(),width:await page.evaluate(()=>document.documentElement.scrollWidth)};
}

