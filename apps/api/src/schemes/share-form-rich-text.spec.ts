import {
  richTextToPlainText,
  sanitizeShareFormRichText,
} from './share-form-rich-text';

describe('sanitizeShareFormRichText', () => {
  it('keeps simple text formatting and removes executable or unsupported content', () => {
    const result = sanitizeShareFormRichText(`
      <p style="text-align:center;background:red">
        <b>重点</b>
        <font color="#ff0000" size="5">红色大字</font>
        <span style="font-size:18px;color:rgb(1, 2, 3);position:fixed">说明</span>
        <hr>
        <script>alert(1)</script>
        <img src=x onerror=alert(2)>
      </p>
    `);

    expect(result).toContain('<b>重点</b>');
    expect(result).toContain('<font color="#ff0000" size="5">红色大字</font>');
    expect(result).toContain('font-size:18px');
    expect(result).toContain('color:rgb(1, 2, 3)');
    expect(result).toContain('text-align:center');
    expect(result).toContain('<hr />');
    expect(result).not.toContain('background');
    expect(result).not.toContain('position');
    expect(result).not.toContain('script');
    expect(result).not.toContain('img');
    expect(result).not.toContain('alert');
  });

  it('returns null for empty rich text', () => {
    expect(sanitizeShareFormRichText('   ')).toBeNull();
  });

  it('keeps compressed image data and rejects remote or unsafe image sources', () => {
    const safeDataUrl = [
      'data:',
      'image',
      '/png',
      ';base64,',
      'iVBORw0KGgo=',
    ].join('');
    const unsafeSvgDataUrl = [
      'data:',
      'image',
      '/svg+xml',
      ';base64,',
      'PHN2Zz48L3N2Zz4=',
    ].join('');
    const result = sanitizeShareFormRichText(`
      <p>方案图片</p>
      <img src="${safeDataUrl}" alt="商品图片" style="width:65%" onerror="alert(1)">
      <img src="https://example.com/remote.png">
      <img src="${unsafeSvgDataUrl}">
      <img src="${safeDataUrl}" alt="超宽图片" style="width:110%">
    `);

    expect(result).toContain(
      `<img src="${safeDataUrl}" alt="商品图片" style="width:65%" />`,
    );
    expect(result).not.toContain('https://example.com');
    expect(result).not.toContain('svg+xml');
    expect(result).not.toContain('onerror');
    expect(result).not.toContain('width:110%');
  });

  it('keeps safe links and forces them to open safely', () => {
    const result = sanitizeShareFormRichText(
      '<p><a href="https://example.com/apply" target="_self">提交入口</a></p>',
    );

    expect(result).toContain('<a href="https://example.com/apply"');
    expect(result).toContain('target="_blank"');
    expect(result).toContain('rel="noopener noreferrer"');
    expect(result).toContain('提交入口');
  });

  it('rejects unsafe link schemes', () => {
    const result = sanitizeShareFormRichText(
      '<p><a href="javascript:alert(1)">链接</a></p>',
    );

    expect(result).not.toContain('javascript');
    expect(result).not.toContain('alert');
    expect(result).toContain('链接');
  });

  it('extracts readable multiline text from formatted scheme content', () => {
    expect(
      richTextToPlainText(
        '<p><strong>黑色</strong> &amp; 白色</p><div>数量：<span style="color:#d92d20">2</span></div>',
      ),
    ).toBe('黑色 & 白色\n数量：2');
  });
});
