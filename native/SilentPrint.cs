// SilentPrint.cs - tiny GDI print helper for the webprint-clone local service.
// Compiled with the .NET Framework csc.exe by setup.ps1 (or on first use).
// Prints a (possibly tall) PNG as one or more silently spooled pages.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Printing;
using System.IO;
using System.Windows.Forms;

internal static class SilentPrint
{
    private static Bitmap _image;
    private static int _pageSrcW;
    private static int _pageSrcH;
    private static int _currentPage;
    private static int _totalPages;

    private static string _imagePath;
    private static string _printerName;
    private static string _paperName;
    private static string _jobName;
    private static string _dryRunDir;
    private static string _printToFile;
    private static string _fit = "contain";
    private static int _copies = 1;
    private static bool _landscape;
    private static bool _verbose;
    private static bool _selectPrinter;

    /// <summary>
    /// 入口：三种模式 —— 原生打印对话框、分页静默打印、dry-run 只导出分页 PNG。
    /// 返回码：0 成功，1 异常，2 参数/文件错误，4 用户取消对话框。
    /// </summary>
    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            if (!ParseArgs(args)) return 2;
            if (_selectPrinter)
            {
                using (var dialog = new PrintDialog())
                {
                    dialog.AllowSomePages = false;
                    dialog.ShowHelp = false;
                    if (dialog.ShowDialog() != DialogResult.OK)
                    {
                        Console.Error.WriteLine("CANCELLED");
                        return 4;
                    }
                    var ps = dialog.PrinterSettings;
                    Console.WriteLine("SELECTED|" + ps.PrinterName + "|" + ps.Copies + "|" +
                        (ps.DefaultPageSettings.Landscape ? "1" : "0"));
                    return 0;
                }
            }
            if (string.IsNullOrEmpty(_imagePath) || !File.Exists(_imagePath))
            {
                Console.Error.WriteLine("ERROR: image file not found: " + _imagePath);
                return 2;
            }

            _image = new Bitmap(_imagePath);
            _totalPages = Math.Max(1, (int)Math.Ceiling((double)_image.Height / _pageSrcH));

            if (_verbose)
                Console.WriteLine("image={0}x{1} pageSrc={2}x{3} pages={4}",
                    _image.Width, _image.Height, _pageSrcW, _pageSrcH, _totalPages);

            if (!string.IsNullOrEmpty(_dryRunDir))
            {
                Directory.CreateDirectory(_dryRunDir);
                for (int i = 0; i < _totalPages; i++)
                {
                    int y = i * _pageSrcH;
                    int h = Math.Min(_pageSrcH, _image.Height - y);
                    int w = Math.Min(_pageSrcW, _image.Width);
                    using (var slice = _image.Clone(new Rectangle(0, y, w, h), _image.PixelFormat))
                        slice.Save(Path.Combine(_dryRunDir, "page-" + (i + 1) + ".png"), ImageFormat.Png);
                }
                Console.WriteLine("DRYRUN pages=" + _totalPages + " dir=" + _dryRunDir);
                return 0;
            }

            using (var doc = new PrintDocument())
            {
                doc.PrintController = new StandardPrintController(); // no progress dialog
                doc.DocumentName = string.IsNullOrEmpty(_jobName) ? "WebPrint Job" : _jobName;

                if (!string.IsNullOrEmpty(_printerName))
                    doc.PrinterSettings.PrinterName = _printerName;

                if (!doc.PrinterSettings.IsValid)
                {
                    Console.Error.WriteLine("ERROR: invalid printer: " + doc.PrinterSettings.PrinterName);
                    return 3;
                }

                doc.PrinterSettings.Copies = (short)Math.Max(1, Math.Min(999, _copies));
                if (!string.IsNullOrEmpty(_printToFile))
                {
                    doc.PrinterSettings.PrintToFile = true;
                    doc.PrinterSettings.PrintFileName = _printToFile;
                }

                if (!string.IsNullOrEmpty(_paperName))
                {
                    bool found = false;
                    foreach (PaperSize ps in doc.PrinterSettings.PaperSizes)
                    {
                        if (string.Equals(ps.PaperName, _paperName, StringComparison.OrdinalIgnoreCase))
                        {
                            doc.DefaultPageSettings.PaperSize = ps;
                            found = true;
                            break;
                        }
                    }
                    if (!found && _verbose)
                        Console.WriteLine("WARN: paper size not found on printer: " + _paperName);
                }
                if (_landscape) doc.DefaultPageSettings.Landscape = true;
                doc.DefaultPageSettings.Margins = new Margins(0, 0, 0, 0);

                doc.PrintPage += OnPrintPage;
                doc.Print();
            }

            Console.WriteLine("PRINTED pages=" + _totalPages + " printer=" +
                (string.IsNullOrEmpty(_printerName) ? "(default)" : _printerName));
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("ERROR: " + ex.Message);
            if (_verbose) Console.Error.WriteLine(ex.ToString());
            return 1;
        }
    }

    /// <summary>
    /// 打印每一页：从高图里切出 pageSrcH 高度的一段，等比缩放后绘到纸张可打印区域。
    /// HasMorePages 控制分页；PrintController 已在 Main 里设为 StandardPrintController（无进度框）。
    /// </summary>
    private static void OnPrintPage(object sender, PrintPageEventArgs e)
    {
        int y = _currentPage * _pageSrcH;
        int h = Math.Min(_pageSrcH, _image.Height - y);
        int w = Math.Min(_pageSrcW, _image.Width);
        if (h <= 0) { e.HasMorePages = false; return; }

        RectangleF area = e.PageSettings.PrintableArea;
        float destW = area.Width;
        float destH = area.Height;
        float drawW = destW, drawH = destH;

        if (_fit == "contain")
        {
            float k = Math.Min(destW / w, destH / h);
            drawW = w * k;
            drawH = h * k;
        }
        else if (_fit == "stretch")
        {
            drawW = destW;
            drawH = destH;
        }
        else
        {
            // natural: 96 dpi -> hundredths of an inch
            drawW = w * 100f / 96f;
            drawH = h * 100f / 96f;
        }

        float x = area.X + (destW - drawW) / 2f;
        float top = area.Y + (destH - drawH) / 2f;

        e.Graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
        e.Graphics.SmoothingMode = SmoothingMode.HighQuality;
        e.Graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
        e.Graphics.DrawImage(
            _image,
            new RectangleF(x, top, drawW, drawH),
            new RectangleF(0, y, w, h),
            GraphicsUnit.Pixel);

        _currentPage++;
        e.HasMorePages = _currentPage < _totalPages;
    }

    private static string ArgValue(string[] args, ref int i, string flag)
    {
        if (i + 1 >= args.Length) throw new ArgumentException("missing value for " + flag);
        return args[++i];
    }

    /// <summary>
    /// 解析命令行参数；--help 打印用法并返回 false。
    /// pageSrcW/H = 逻辑纸张像素 × 渲染倍率，即高图里每一页的像素高度。
    /// </summary>
    private static bool ParseArgs(string[] args)
    {
        int pageW = 794, pageH = 1123, scale = 2;
        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i];
            switch (a)
            {
                case "--image": _imagePath = ArgValue(args, ref i, a); break;
                case "--printer": _printerName = ArgValue(args, ref i, a); break;
                case "--paper": _paperName = ArgValue(args, ref i, a); break;
                case "--job-name": _jobName = ArgValue(args, ref i, a); break;
                case "--dry-run": _dryRunDir = ArgValue(args, ref i, a); break;
                case "--print-to-file": _printToFile = ArgValue(args, ref i, a); break;
                case "--fit": _fit = ArgValue(args, ref i, a); break;
                case "--copies": int.TryParse(ArgValue(args, ref i, a), out _copies); break;
                case "--page-w": int.TryParse(ArgValue(args, ref i, a), out pageW); break;
                case "--page-h": int.TryParse(ArgValue(args, ref i, a), out pageH); break;
                case "--scale": int.TryParse(ArgValue(args, ref i, a), out scale); break;
                case "--landscape": _landscape = true; break;
                case "--select-printer": _selectPrinter = true; break;
                case "--verbose": _verbose = true; break;
                case "--help":
                    Console.WriteLine("SilentPrint --image <png> --page-w <px> --page-h <px> --scale <n> " +
                        "[--printer <name>] [--copies <n>] [--paper <name>] [--landscape] [--job-name <n>] " +
                        "[--dry-run <dir>] [--print-to-file <path>] [--select-printer] " +
                        "[--fit contain|stretch|natural] [--verbose]");
                    return false;
                default:
                    Console.Error.WriteLine("WARN: unknown arg " + a);
                    break;
            }
        }
        if (scale < 1) scale = 1;
        _pageSrcW = pageW * scale;
        _pageSrcH = pageH * scale;
        return true;
    }
}
