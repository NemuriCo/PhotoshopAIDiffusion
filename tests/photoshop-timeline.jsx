#target photoshop
// Run from this project's tests directory. Only the new test document is modified.
(function () {
    var root = File($.fileName).parent.parent;
    var output = new Folder(root.fsName + "/.runtime");
    if (!output.exists || !File(root.fsName + "/plugin/manifest.json").exists)
        throw Error("Run this test from the PhotoshopAIDiffusion project");
    var log = new File(output.fsName + "/timeline-test-" + new Date().getTime() + ".txt");
    log.encoding = "UTF-8";
    if (log.exists || !log.open("w")) throw Error("Could not create the test report");
    var doc, sid = stringIDToTypeID;
    function report(line) { log.writeln(line); }
    function property(key) {
        var ref = new ActionReference();
        ref.putProperty(sid("property"),sid(key)); ref.putClass(sid("timeline"));
        return executeActionGet(ref);
    }
    function move(event,seconds,frame,rate) {
        var time = new ActionDescriptor(), args = new ActionDescriptor();
        time.putInteger(sid("seconds"),seconds); time.putInteger(sid("frame"),frame);
        time.putDouble(sid("frameRate"),rate);
        args.putObject(sid("timeOffset"),sid("timecode"),time);
        executeAction(sid(event),args,DialogModes.NO);
    }
    function seek(index,rate) {
        var ref = new ActionReference(), time = new ActionDescriptor(), args = new ActionDescriptor();
        ref.putProperty(sid("property"),sid("time")); ref.putClass(sid("timeline"));
        time.putInteger(sid("seconds"),0); time.putInteger(sid("frame"),index);
        time.putDouble(sid("frameRate"),rate);
        args.putReference(sid("null"),ref); args.putObject(sid("to"),sid("timecode"),time);
        executeAction(sid("set"),args,DialogModes.NO);
    }
    try {
        report("Photoshop " + app.version);
        doc = app.documents.add(UnitValue(8,"px"),UnitValue(8,"px"),72,"录制时间轴测试",
                                NewDocumentMode.RGB,DocumentFill.WHITE);
        var expected = ["FF0000","0000FF"], layers = [];
        for (var i=0;i<expected.length;i++) {
            var layer = doc.artLayers.add(), color = new SolidColor();
            color.rgb.hexValue = expected[i]; layer.name = String(i);
            doc.selection.selectAll(); doc.selection.fill(color); doc.selection.deselect();
            layers.push(layer);
        }
        var enabled = false;
        try { enabled = property("enabled").getBoolean(sid("enabled")); }
        catch (absent) { report("initial timeline unavailable: " + absent.number); }
        if (!enabled) {
            var activeFrame = new ActionReference(), existingFrame;
            activeFrame.putEnumerated(sid("animationFrameClass"),sid("ordinal"),sid("targetEnum"));
            try { existingFrame = executeActionGet(activeFrame); }
            catch (notFrameAnimation) { report("no frame-animation target"); }
            if (existingFrame) throw Error("Existing frame animation detected before creating timeline");
        }
        if (!enabled)
            executeAction(sid("makeTimeline"),new ActionDescriptor(),DialogModes.NO);
        report("video timeline enabled=" + property("enabled").getBoolean(sid("enabled")));
        var fps = property("frameRate").getDouble(sid("frameRate"));
        for (var i=0;i<layers.length;i++) {
            doc.activeLayer = layers[i];
            move("moveInTime",-1000000,0,fps); move("moveOutTime",-1000000,0,fps);
            if (i) move("moveAllTime",0,i,fps);
        }
        var group = doc.layerSets.add(); group.name = "[Rec] 0-2: 时间轴测试";
        for (var j=0;j<layers.length;j++) layers[j].move(group,ElementPlacement.INSIDE);
        for (var f=0;f<expected.length;f++) {
            seek(f,fps);
            var sample = doc.colorSamplers.add([UnitValue(4,"px"),UnitValue(4,"px")]);
            var actual = sample.color.rgb.hexValue.toUpperCase(); sample.remove();
            report("frame " + f + " = " + actual);
            if (actual !== expected[f]) throw Error("Unexpected frame color at " + f);
        }
        report("PASS fps=" + fps);
    } catch (err) {
        report("FAIL " + err.toString() + " line=" + err.line);
    } finally {
        try { if (doc) doc.close(SaveOptions.DONOTSAVECHANGES); }
        finally { log.close(); }
    }
})();
